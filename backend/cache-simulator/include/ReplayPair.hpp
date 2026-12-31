#pragma once

#include "ArgParser.hpp"
#include "BatchInput.hpp"
#include "TraceParser.hpp"
#include "TraceProcessor.hpp"
#include <memory>

inline void configure_replay(TraceProcessor &processor, const SimulatorOptions &opts) {
  if (opts.fast_mode) processor.set_fast_mode(true);
  if (opts.prefetch_policy != PrefetchPolicy::NONE)
    processor.enable_prefetching(opts.prefetch_policy, opts.prefetch_degree);
}

// Read both streams in order. Only the common prefix can share simulation:
// even a byte-identical later function may see different cache and predictor state.
class ReplayPair {
  struct Input {
    TraceParser parser{true};
    size_t count = 0;
    std::optional<uint32_t> thread;

    void process(std::string_view record, TraceProcessor &processor,
                 const SimulatorOptions &opts, size_t limit) {
      auto line = parser.parse_line(record);
      if (line.kind == TraceLineKind::Error) throw std::invalid_argument(line.error);
      if (!line.event) return;
      auto &event = *line.event;
      if (++count > limit) throw std::length_error("Paired trace exceeds event limit");
      if (thread && *thread != event.thread_id)
        throw std::invalid_argument("Paired replay requires a single thread per trace");
      thread = event.thread_id;
      if (opts.cache_config.branch_predictor == "btfnt" && event.is_branch && !event.branch_backward)
        throw std::invalid_argument("BTFNT requires machine branch directions");
      if (opts.function_trace || parser.manifest().function_tags) event.decode_function_tag();
      processor.process(event);
    }
  };

  std::unique_ptr<TraceProcessor> changed;

public:
  Input before;
  std::optional<Input> suffix;
  const Input &after() const { return suffix ? *suffix : before; }
  TraceProcessor original;
  size_t shared = 0;

  const TraceProcessor &edited() const { return changed ? *changed : original; }

  ReplayPair(const SimulatorOptions &opts, std::istream &second, size_t limit)
      : original(opts.cache_config, true, opts.timeline_cycles) {
    if (!opts.json_output || opts.stream_mode || opts.flamegraph_output || opts.cache_segments || opts.num_cores > 1)
      throw std::invalid_argument("Paired replay requires single-core batch JSON without segment caching");
    const auto &cfg = opts.cache_config;
    for (const auto *level : {&cfg.l1_data, &cfg.l1_inst, &cfg.l2, &cfg.l3})
      if (level->policy == EvictionPolicy::RANDOM || level->policy == EvictionPolicy::BRRIP)
        throw std::invalid_argument("Paired replay requires deterministic eviction");
    configure_replay(original, opts);
    BatchInput a, b(&second);
    auto left = a.record();
    auto right = b.record();
    while (left && left == right) {
      before.process(*left, original, opts, limit);
      left = a.record();
      right = b.record();
    }
    // Copy parser state too. A differing header, tag or site declaration must
    // split the histories even when the next raw operand looks identical.
    shared = before.count;
    if (left || right) {
      suffix.emplace(before);
      changed = std::make_unique<TraceProcessor>(original);
      for (; left; left = a.record()) before.process(*left, original, opts, limit);
      for (; right; right = b.record()) suffix->process(*right, *changed, opts, limit);
    }
    if (!before.parser.manifest().matches_capture(before.count) ||
        (suffix && !suffix->parser.manifest().matches_capture(suffix->count)))
      throw std::invalid_argument("Paired replay requires complete, unsampled traces with matching trailers");
    if (opts.timeline_cycles && (!original.get_pipeline_stats().instructions || !edited().get_pipeline_stats().instructions))
      throw std::invalid_argument("Cycle intervals require instruction counts in both traces");
  }
};
