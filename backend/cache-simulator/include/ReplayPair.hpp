#pragma once

#include "ArgParser.hpp"
#include "TraceParser.hpp"
#include "TraceProcessor.hpp"
#include <memory>
#include <tuple>

// Read both streams in order. Only the common prefix can share simulation:
// even a byte-identical later function may see different cache and predictor state.
class ReplayPair {
  struct Input {
    TraceParser parser;
    size_t count = 0;
    std::optional<uint32_t> thread;

    std::optional<TraceEvent> next(std::istream &stream, const SimulatorOptions &opts, size_t limit) {
      while (!parser.manifest().end) {
        auto line = parser.next(stream);
        if (!line) break;
        if (line->kind == TraceLineKind::Error) throw std::invalid_argument(line->error);
        if (!line->event) continue;
        auto &event = *line->event;
        if (++count > limit) throw std::length_error("Paired trace exceeds event limit");
        if (thread && *thread != event.thread_id)
          throw std::invalid_argument("Paired replay requires a single thread per trace");
        thread = event.thread_id;
        if (opts.cache_config.branch_predictor == "btfnt" && event.is_branch && !event.branch_backward)
          throw std::invalid_argument("BTFNT requires machine branch directions");
        if (opts.function_trace || parser.manifest().function_tags) event.decode_function_tag();
        return std::move(line->event);
      }
      const auto &m = parser.manifest();
      if (m.end && parser.next(stream))
        throw std::invalid_argument("Paired replay requires a terminal end marker");
      if (!count || !m.end || m.end->events_emitted != count || m.end->events_observed != count ||
          (m.capture && (m.capture->sample_rate != 1 || m.capture->truncated ||
                         (m.capture->event_limit && count > m.capture->event_limit))))
        throw std::invalid_argument("Paired replay requires complete, unsampled traces with matching trailers");
      return std::nullopt;
    }
  };

  static auto identity(const TraceEvent &e) {
    return std::make_tuple(e.is_write, e.is_icache, e.is_prefetch, e.is_vector,
        e.is_atomic, e.is_rmw, e.is_cmpxchg, e.is_memcpy, e.is_memset, e.is_memmove,
        e.is_branch, e.prefetch_hint, e.address, e.src_address, e.size, e.thread_id,
        e.branch_id, e.branch_taken, e.branch_backward, std::string_view(e.file),
        e.line, e.function_id, e.code_location);
  }

  std::unique_ptr<TraceProcessor> changed;

public:
  Input before, after;
  TraceProcessor original;
  size_t shared = 0;

  const TraceProcessor &edited() const { return changed ? *changed : original; }

  ReplayPair(const SimulatorOptions &opts, std::istream &a, std::istream &b, size_t limit)
      : original(opts.cache_config, true, opts.timeline_cycles) {
    if (!opts.json_output || opts.stream_mode || opts.flamegraph_output || opts.cache_segments || opts.num_cores > 1)
      throw std::invalid_argument("Paired replay requires single-core batch JSON without segment caching");
    const auto &cfg = opts.cache_config;
    for (const auto *level : {&cfg.l1_data, &cfg.l1_inst, &cfg.l2, &cfg.l3})
      if (level->policy == EvictionPolicy::RANDOM || level->policy == EvictionPolicy::BRRIP)
        throw std::invalid_argument("Paired replay requires deterministic eviction");
    if (opts.fast_mode) original.set_fast_mode(true);
    if (opts.prefetch_policy != PrefetchPolicy::NONE)
      original.enable_prefetching(opts.prefetch_policy, opts.prefetch_degree);
    auto left = before.next(a, opts, limit);
    auto right = after.next(b, opts, limit);
    while (left && right && identity(*left) == identity(*right)) {
      original.process(*left);
      ++shared;
      left = before.next(a, opts, limit);
      right = after.next(b, opts, limit);
    }
    if (left || right) {
      changed = std::make_unique<TraceProcessor>(original);
      for (; left; left = before.next(a, opts, limit)) original.process(*left);
      for (; right; right = after.next(b, opts, limit)) changed->process(*right);
    }
    if (opts.timeline_cycles && (!original.get_pipeline_stats().instructions || !edited().get_pipeline_stats().instructions))
      throw std::invalid_argument("Cycle intervals require instruction counts in both traces");
  }
};
