#include "../include/ArgParser.hpp"
#include "../include/JsonOutput.hpp"
#include "../include/MultiCoreTraceProcessor.hpp"
#include "../include/OptimizationSuggester.hpp"
#include "../include/SegmentCache.hpp"
#include "../include/TraceParser.hpp"
#include "../include/TraceBatch.hpp"
#include "../include/TraceProcessor.hpp"
#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif
#include <iomanip>
#include <iostream>
#include <sstream>
#include <unordered_set>
#include <type_traits>
#include <utility>
#include <vector>

constexpr size_t kMaxTraceEvents = 2'000'000;

// Amortize input overhead without waiting for a full block on an open pipe.
// A malformed record must fail even if its producer is still running.
class BatchInput final : public std::streambuf {
  char bytes[64 * 1024];
  std::istream input{this};

public:
  // Most records fit in one block. Only split records and the unterminated
  // final line need the parser's bounded copying reader.
  std::optional<TraceLineResult> next(TraceParser &parser) {
    if (sgetc() == traits_type::eof()) return std::nullopt;
    auto end = static_cast<const char *>(std::memchr(gptr(), '\n', egptr() - gptr()));
    if (!end) return parser.next(input);
    std::string_view line(gptr(), end - gptr());
    gbump(static_cast<int>(line.size() + 1));
    return parser.parse_line(line);
  }

private:
  int_type underflow() override {
    for (;;) {
#ifdef _WIN32
      const auto n = _read(_fileno(stdin), bytes, sizeof bytes);
#else
      const auto n = ::read(STDIN_FILENO, bytes, sizeof bytes);
#endif
      if (n < 0 && errno == EINTR) continue;
      if (n < 0) throw std::ios_base::failure("trace input failed");
      if (!n) return traits_type::eof();
      setg(bytes, bytes, bytes + n);
      return traits_type::to_int_type(*bytes);
    }
  }
};

std::string escape_svg_text(std::string_view value) {
  std::string escaped;
  escaped.reserve(value.size());
  for (unsigned char c : value) {
    switch (c) {
      case '&': escaped += "&amp;"; break;
      case '<': escaped += "&lt;"; break;
      case '>': escaped += "&gt;"; break;
      case '"': escaped += "&quot;"; break;
      case '\'': escaped += "&apos;"; break;
      default:
        if (c < 0x20 && c != '\t' && c != '\n' && c != '\r')
          escaped += "?";
        else
          escaped += static_cast<char>(c);
    }
  }
  return escaped;
}

std::string truncate_svg_label(std::string label, size_t max_bytes = 30) {
  if (label.size() <= max_bytes)
    return label;
  size_t start = label.size() - (max_bytes - 3);
  while (start < label.size() &&
         (static_cast<unsigned char>(label[start]) & 0xC0) == 0x80)
    ++start;
  return "..." + label.substr(start);
}

// Generate SVG flamegraph showing cache miss distribution
template<typename HotLineType>
void output_flamegraph_svg(const std::vector<HotLineType>& hot_lines, const std::string& title) {
  if (hot_lines.empty()) {
    std::cout << "<!-- No cache misses to display -->\n";
    return;
  }

  // SVG dimensions
  const int width = 800;
  const int bar_height = 20;
  const int margin = 40;
  const int title_height = 30;
  const int legend_height = 40;

  // Calculate max misses for scaling
  uint64_t max_misses = 0;
  uint64_t total_misses = 0;
  for (const auto& h : hot_lines) {
    if (h.misses > max_misses) max_misses = h.misses;
    total_misses += h.misses;
  }

  int height = title_height + (hot_lines.size() * (bar_height + 4)) + legend_height + margin;

  // SVG header
  std::cout << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
  std::cout << "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 " << width << " " << height << "\">\n";
  std::cout << "<style>\n";
  std::cout << "  .title { font: bold 16px sans-serif; fill: #333; }\n";
  std::cout << "  .label { font: 11px monospace; fill: #fff; }\n";
  std::cout << "  .count { font: 10px sans-serif; fill: #666; }\n";
  std::cout << "  .legend { font: 12px sans-serif; fill: #666; }\n";
  std::cout << "  .bar { cursor: pointer; }\n";
  std::cout << "  .bar:hover { opacity: 0.8; }\n";
  std::cout << "</style>\n";

  // Background
  std::cout << "<rect width=\"100%\" height=\"100%\" fill=\"#fafafa\"/>\n";

  // Title
  std::cout << "<text x=\"" << margin << "\" y=\"24\" class=\"title\">"
            << escape_svg_text(title) << " - Cache Miss Distribution</text>\n";

  // Bars
  int y = title_height + 10;
  for (const auto& h : hot_lines) {
    double bar_width = max_misses == 0
        ? 1.0
        : static_cast<double>(h.misses) / max_misses *
              (width - 2 * margin - 100);
    if (bar_width < 1) bar_width = 1;

    // Color based on miss rate
    std::string color;
    double miss_rate = h.miss_rate();
    if (miss_rate > 0.5) color = "#e74c3c";       // Red - high miss rate
    else if (miss_rate > 0.2) color = "#f39c12";  // Orange - medium
    else color = "#27ae60";                        // Green - low

    // Bar
    std::cout << "<g class=\"bar\">\n";
    std::cout << "  <rect x=\"" << margin << "\" y=\"" << y
              << "\" width=\"" << bar_width << "\" height=\"" << bar_height
              << "\" fill=\"" << color << "\" rx=\"2\"/>\n";

    // Label (file:line)
    std::string label = h.file + ":" + std::to_string(h.line);
    label = truncate_svg_label(std::move(label));
    std::cout << "  <text x=\"" << (margin + 4) << "\" y=\"" << (y + 14)
              << "\" class=\"label\">" << escape_svg_text(label) << "</text>\n";

    // Count on right
    std::cout << "  <text x=\"" << (width - margin + 5) << "\" y=\"" << (y + 14)
              << "\" class=\"count\">" << h.misses << " ("
              << std::fixed << std::setprecision(1) << (miss_rate * 100) << "%)</text>\n";
    std::cout << "</g>\n";

    y += bar_height + 4;
  }

  // Legend
  y += 10;
  std::cout << "<text x=\"" << margin << "\" y=\"" << y
            << "\" class=\"legend\">Total: " << total_misses << " misses across "
            << hot_lines.size() << " locations</text>\n";

  std::cout << "</svg>\n";
}

template <typename Processor>
static void write_advanced_stats(std::ostream &out, const Processor &processor) {
  const auto &sw_pf = processor.get_software_prefetch_stats();
  const auto &vec = processor.get_vector_stats();
  const auto &atomic = processor.get_atomic_stats();
  const auto &mem = processor.get_memory_intrinsic_stats();

  const bool has_atomic = atomic.load_count || atomic.store_count || atomic.rmw_count || atomic.cmpxchg_count;
  const bool has_intrinsics = mem.memcpy_count || mem.memset_count || mem.memmove_count;
  if (sw_pf.issued || vec.loads || vec.stores || has_atomic || has_intrinsics) {
    out << ",\n  \"advancedStats\": {\n";
    bool need_comma = false;
    if (sw_pf.issued > 0) {
      out << "    \"softwarePrefetch\": {\"issued\": " << sw_pf.issued
                << ", \"useful\": " << sw_pf.useful
                << ", \"accuracy\": " << std::fixed << std::setprecision(3) << sw_pf.accuracy() << "}";
      need_comma = true;
    }
    if (vec.loads > 0 || vec.stores > 0) {
      if (need_comma) out << ",\n";
      out << "    \"vector\": {\"loads\": " << vec.loads
                << ", \"stores\": " << vec.stores
                << ", \"bytesLoaded\": " << vec.bytes_loaded
                << ", \"bytesStored\": " << vec.bytes_stored
                << ", \"crossLineAccesses\": " << vec.cross_line_accesses << "}";
      need_comma = true;
    }
    if (has_atomic) {
      if (need_comma) out << ",\n";
      out << "    \"atomic\": {\"loads\": " << atomic.load_count
                << ", \"stores\": " << atomic.store_count
                << ", \"rmw\": " << atomic.rmw_count
                << ", \"cmpxchg\": " << atomic.cmpxchg_count << "}";
      need_comma = true;
    }
    if (has_intrinsics) {
      if (need_comma) out << ",\n";
      out << "    \"memoryIntrinsics\": {\"memcpyCount\": " << mem.memcpy_count
                << ", \"memcpyBytes\": " << mem.memcpy_bytes
                << ", \"memsetCount\": " << mem.memset_count
                << ", \"memsetBytes\": " << mem.memset_bytes
                << ", \"memmoveCount\": " << mem.memmove_count
                << ", \"memmoveBytes\": " << mem.memmove_bytes << "}";
    }
    out << "\n  }";
  }
}

template <typename Processor>
static cache_explorer::CachedSegmentResult process_batch(
    Processor &processor, TraceBatch &batch, const SimulatorOptions &opts) {
  using namespace cache_explorer;
  CachedSegmentResult skipped;
  if (!opts.cache_segments || batch.empty()) {
    batch.drain(processor);
    return skipped;
  }

  const auto &events = batch;
  SegmentCache cache(opts.segment_size, 10000);

  size_t i = 0;
  while (i < events.size()) {
    // Cache state hash: hash of the previous TWO segments' events.
    // Two segments of history avoids false hits in alternating patterns (ABABAB...)
    // where a 1-segment history would match B-cold with B-warm contexts.
    // During warmup (i < 2*seg), use i as a unique sentinel to prevent false matches.
    size_t history_len = 2 * opts.segment_size;
    uint64_t cache_state_hash = (i < history_len)
        ? static_cast<uint64_t>(i)
        : SegmentCache::hash_pattern(events, i - history_len, history_len);

    auto cached = cache.lookup(events, i, cache_state_hash);

    if (cached.has_value()) {
      // Cache HIT - accumulate stats instead of re-simulating
      skipped.l1d_hits += cached->l1d_hits;
      skipped.l1d_misses += cached->l1d_misses;
      skipped.l1i_hits += cached->l1i_hits;
      skipped.l1i_misses += cached->l1i_misses;
      skipped.l2_hits += cached->l2_hits;
      skipped.l2_misses += cached->l2_misses;
      skipped.l3_hits += cached->l3_hits;
      skipped.l3_misses += cached->l3_misses;
      skipped.coherence_invalidations += cached->coherence_invalidations;
      skipped.modified_forwards += cached->modified_forwards;
      skipped.peer_fills += cached->peer_fills;
      skipped.dtlb_hits += cached->dtlb_hits;
      skipped.dtlb_misses += cached->dtlb_misses;
      skipped.itlb_hits += cached->itlb_hits;
      skipped.itlb_misses += cached->itlb_misses;
      i += cached->segment_length;
    } else {
      // Cache MISS - simulate and cache result
      auto stats_before    = processor.get_stats();
      auto tlb_before      = processor.get_cache_system().get_tlb_stats();

      size_t segment_end = std::min(i + opts.segment_size, events.size());
      batch.replay(processor, i, segment_end);

      auto stats_after = processor.get_stats();
      auto tlb_after   = processor.get_cache_system().get_tlb_stats();

      // Compute per-segment deltas
      CachedSegmentResult result;
      result.segment_length = segment_end - i;
      if constexpr (std::is_same_v<Processor, MultiCoreTraceProcessor>) {
        for (size_t core = 0; core < stats_before.l1_per_core.size(); ++core) {
          result.l1d_hits += stats_after.l1_per_core[core].hits - stats_before.l1_per_core[core].hits;
          result.l1d_misses += stats_after.l1_per_core[core].misses - stats_before.l1_per_core[core].misses;
        }
        result.coherence_invalidations = stats_after.coherence_invalidations - stats_before.coherence_invalidations;
        result.modified_forwards = stats_after.modified_forwards - stats_before.modified_forwards;
        result.peer_fills = stats_after.peer_fills - stats_before.peer_fills;
      } else {
        result.l1d_hits = stats_after.l1d.hits - stats_before.l1d.hits;
        result.l1d_misses = stats_after.l1d.misses - stats_before.l1d.misses;
        result.l1i_hits = stats_after.l1i.hits - stats_before.l1i.hits;
        result.l1i_misses = stats_after.l1i.misses - stats_before.l1i.misses;
      }
      result.l2_hits   = stats_after.l2.hits   - stats_before.l2.hits;
      result.l2_misses = stats_after.l2.misses - stats_before.l2.misses;
      result.l3_hits   = stats_after.l3.hits   - stats_before.l3.hits;
      result.l3_misses = stats_after.l3.misses - stats_before.l3.misses;
      result.dtlb_hits   = tlb_after.dtlb.hits   - tlb_before.dtlb.hits;
      result.dtlb_misses = tlb_after.dtlb.misses - tlb_before.dtlb.misses;
      result.itlb_hits   = tlb_after.itlb.hits   - tlb_before.itlb.hits;
      result.itlb_misses = tlb_after.itlb.misses - tlb_before.itlb.misses;

      cache.store(events, i, cache_state_hash, result);
      i = segment_end;
    }
  }

  if (opts.verbose && !opts.json_output) {
    std::cerr << "\n[Segment Cache] Hits: " << cache.get_hits()
              << " Misses: " << cache.get_misses()
              << " Hit Rate: " << std::fixed << std::setprecision(1)
              << (cache.get_hit_rate() * 100.0) << "%\n";
  }
  return skipped;
}

static TLBHierarchyStats with_skipped_segments(
    TLBHierarchyStats tlb, const cache_explorer::CachedSegmentResult &skipped) {
  tlb.dtlb.hits += skipped.dtlb_hits;
  tlb.dtlb.misses += skipped.dtlb_misses;
  tlb.itlb.hits += skipped.itlb_hits;
  tlb.itlb.misses += skipped.itlb_misses;
  return tlb;
}

static void write_data_timing(std::ostream &out, const CacheHierarchyConfig &cfg,
                              const CacheStats &l1, const MultiCoreStats &stats, uint64_t tlb_misses) {
  TimingStats timing;
  timing.l1_hit_cycles = l1.hits * cfg.latency.l1_hit;
  timing.l2_hit_cycles = stats.l2.hits * cfg.latency.l2_hit;
  timing.l3_hit_cycles = stats.l3.hits * cfg.latency.l3_hit;
  const auto &last = cfg.l3.kb_size ? stats.l3 : stats.l2;
  timing.memory_cycles = last.misses * cfg.latency.memory;
  timing.tlb_miss_cycles = tlb_misses * cfg.latency.tlb_miss_penalty;
  timing.total_cycles = timing.l1_hit_cycles + timing.l2_hit_cycles +
                        timing.l3_hit_cycles + timing.memory_cycles + timing.tlb_miss_cycles;
  JsonOutput::write_timing_stats(out, timing, l1.total_accesses(), cfg.latency);
}

static void write_multicore_analysis(std::ostream &out, const SimulatorOptions &opts,
                                     const MultiCoreTraceProcessor &processor,
                                     const MultiCoreStats &stats,
                                     const std::vector<MultiCoreSourceStats> &hot,
                                     const std::vector<FalseSharingReport> &false_sharing,
                                     const cache_explorer::CachedSegmentResult &skipped = {}) {
  const bool streaming = opts.stream_mode;
  const auto &cfg = opts.cache_config;
  CacheStats l1_total;
  for (const auto &l1 : stats.l1_per_core) {
    l1_total += l1;
  }

  JsonOutput::write_cache_config(out, cfg);
  out << "  \"levels\": {\n";
  JsonOutput::write_cache_stats(out, streaming ? "l1d" : "l1", l1_total, false);
  JsonOutput::write_cache_stats(out, "l2", stats.l2, false);
  JsonOutput::write_cache_stats(out, "l3", stats.l3, true);
  out << "  },\n";

  const auto tlb = with_skipped_segments(processor.get_cache_system().get_tlb_stats(), skipped);
  JsonOutput::write_tlb_stats(out, tlb);
  JsonOutput::write_coherence_stats(out, stats);
  JsonOutput::write_hot_lines_multicore(out, hot);
  JsonOutput::write_suggestions(out, OptimizationSuggester::analyze(
      false_sharing, hot, stats, cfg.l1_data.line_size));
  out << ",\n";
  // The model has no peer-transfer cost. A zero-cycle transfer would bias
  // both the aggregate and the average, including on split accesses.
  if (!stats.peer_fills) write_data_timing(out, cfg, l1_total, stats, tlb.dtlb.misses);
  constexpr auto scope =
      "Multi-core results cover data accesses only. Instruction fetches and branches are "
      "excluded from cache and TLB traffic. Execution estimates are unavailable.";
  JsonOutput::write_execution_unavailable(out, scope);
  out << ",\n";
  JsonOutput::write_execution_subsystem_unavailable(out, scope, opts.cache_segments ? nullptr : &processor.get_cache_system());

  // Prefetch stats (if enabled)
  if (opts.prefetch_policy != PrefetchPolicy::NONE) {
    // Aggregate prefetch stats from all cores
    PrefetchStats total_pf;
    for (const auto &pf : stats.prefetch_per_core) {
      total_pf.prefetches_issued += pf.prefetches_issued;
      total_pf.prefetches_useful += pf.prefetches_useful;
    }
    JsonOutput::write_prefetch_stats(out, ArgParser::prefetch_policy_name(opts.prefetch_policy),
                                     opts.prefetch_degree, total_pf);
  }

  write_advanced_stats(out, processor);
}

static int run_simulator(int argc, char *argv[]) {
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);
  // Parse command line arguments
  SimulatorOptions opts;
  try {
    opts = ArgParser::parse(argc, argv);
  } catch (const std::exception& error) {
    std::cerr << "Error: " << error.what() << "\n";
    ArgParser::print_usage(argv[0]);
    return 2;
  }

  if (opts.show_help) {
    ArgParser::print_usage(argv[0]);
    return 0;
  }
  if (opts.check_config) return 0;
  if (!opts.lab.empty() && opts.stream_mode) {
    std::cerr << "Hardware Lab requires batch analysis; streaming uses a different multicore model.\n";
    return 2;
  }

  // Extract commonly used values for readability
  const std::string& config_name = opts.config_name;
  int num_cores = opts.num_cores;
  bool verbose = opts.verbose;
  bool json_output = opts.json_output;
  bool stream_mode = opts.stream_mode;
  bool flamegraph_output = opts.flamegraph_output;
  bool fast_mode = opts.fast_mode;
  PrefetchPolicy prefetch_policy = opts.prefetch_policy;
  int prefetch_degree = opts.prefetch_degree;
  CacheHierarchyConfig cfg = opts.cache_config;
  HardwareProfileMetadata profile = ArgParser::get_profile_metadata(config_name);

  // Streaming mode: process events as they arrive and output JSON for each
  // Uses MultiCoreTraceProcessor to handle both single and multi-threaded code
  if (stream_mode) {
    // The auto default accommodates threads discovered as the trace arrives.
    MultiCoreTraceProcessor processor(num_cores == 0 ? 8 : num_cores,
                                       cfg.l1_data, cfg.l2, cfg.l3,
                                       prefetch_policy, prefetch_degree);
    // Pretty-printed JSON fragments must not split a streaming NDJSON record.
    // Serialized string newlines are already escaped by JsonOutput::escape.
    const auto write_fragment = [](auto writer) {
      std::ostringstream fragment;
      writer(fragment);
      std::string text = fragment.str();
      text.erase(std::remove_if(text.begin(), text.end(), [](char c) {
        return c == '\n' || c == '\r';
      }), text.end());
      std::cout << text;
    };
    if (fast_mode) {
      processor.set_fast_mode(true);
    }

    size_t event_count = 0;
    size_t batch_size = 50;  // Batch events for efficiency
    size_t batch_count = 0;

    // A copy may touch thousands of cache lines. Retain its source once.
    std::vector<JsonOutput::TimelineEvent> recent_events;
    recent_events.reserve(batch_size);
    processor.set_event_callback([&](const EventResult &result) {
      // Source reads and destination writes form separate contiguous ranges.
      if (recent_events.empty() || recent_events.back().index != event_count ||
          recent_events.back().is_write != result.is_write) {
        recent_events.push_back({event_count, result.is_write, uint32_t(cfg.l1_data.line_size),
                                 {}, result.access_address, result.file, result.line});
      }
      recent_events.back().hit_levels.push_back(
          result.l1_hit ? 1 : result.l2_hit ? 2 : result.l3_hit ? 3 : result.peer_fill ? 6 : 4);
    });

    auto flush_progress = [&] {
      auto stats = processor.get_stats();
      CacheStats l1_total;
      for (const auto &l1 : stats.l1_per_core) {
        l1_total.hits += l1.hits;
        l1_total.misses += l1.misses;
        l1_total.writebacks += l1.writebacks;
      }
      JsonOutput::write_stream_progress(std::cout, event_count, processor.get_thread_count(),
          l1_total, stats.l2, stats.l3, stats.coherence_invalidations, recent_events);
      recent_events.clear();
      batch_count = 0;
    };

    // Output header with multicore info
    JsonOutput::write_stream_start(std::cout, config_name, true);

    TraceParser trace_parser;
    while (auto input = trace_parser.next(std::cin)) {
      auto &parsed = *input;
      if (parsed.kind == TraceLineKind::Error) {
        std::cout << "{\"type\":\"error\",\"message\":\""
                  << JsonOutput::escape(parsed.error) << "\"}\n";
        return 2;
      }
      if (parsed.kind != TraceLineKind::Event) continue;
      TraceEvent &event = *parsed.event;

      if (event_count >= kMaxTraceEvents) {
        std::cout << "{\"type\":\"error\",\"message\":\"Trace exceeds the 2000000 event safety limit\"}\n";
        return 2;
      }

      event_count++;
      processor.process(event);
      batch_count++;

      if (batch_count >= batch_size) flush_progress();
    }
    if (!recent_events.empty()) flush_progress();

    // Output final results
    auto stats = processor.get_stats();
    auto hot = processor.get_hot_lines(10);
    auto false_sharing = processor.get_cache_system().get_false_sharing_reports(true);

    std::cout << "{\"type\":\"complete\""
              << ",\"events\":" << event_count
              << ",\"threads\":" << processor.get_thread_count()
              << ",\"cores\":" << processor.get_num_cores() << ",";
    write_fragment([&](std::ostream &out) {
      JsonOutput::write_profile_metadata(out, profile, cfg,
                                         ArgParser::prefetch_policy_name(prefetch_policy),
                                         prefetch_degree, processor.get_num_cores(), true);
      out << ",";
      write_multicore_analysis(out, opts, processor, stats, hot, false_sharing);
    });

    if (!false_sharing.empty()) JsonOutput::write_false_sharing_compact(std::cout, false_sharing);

    if (trace_parser.manifest().version == 2) {
      std::cout << ",";
      JsonOutput::write_binary_attribution(
          std::cout, trace_parser.manifest(), processor.get_code_hotspots(), cfg);
    }
    if (opts.expect_trace_end) {
      std::cout << ",";
      JsonOutput::write_trace_completeness(std::cout, trace_parser.manifest(), event_count);
    }

    std::cout << "}\n" << std::flush;
    return 0;
  }

  // Batch mode: Read all events first to detect thread count
  TraceBatch events;
  bool has_code_locations = false;
  std::unordered_set<uint32_t> threads;
  uint32_t last_thread = 0;

  BatchInput buffer;
  TraceParser trace_parser;
  while (auto input = buffer.next(trace_parser)) {
    auto &parsed = *input;
    if (parsed.kind == TraceLineKind::Error) {
      std::cerr << "Error: " << parsed.error << "\n";
      return 2;
    }
    if (parsed.kind == TraceLineKind::Event) {
      TraceEvent &event = *parsed.event;
      if (events.size() >= kMaxTraceEvents) {
        std::cerr << "Error: trace exceeds the " << kMaxTraceEvents
                  << " event safety limit\n";
        return 2;
      }
      if (cfg.branch_predictor == "btfnt" && event.is_branch && !event.branch_backward.has_value()) {
        std::cerr << "Error: BTFNT requires D0/D1 machine-target direction on every branch event. LLVM source traces do not supply it.\n";
        return 2;
      }
      if (threads.empty() || last_thread != event.thread_id) {
        last_thread = event.thread_id;
        threads.insert(last_thread);
      }
      has_code_locations |= event.code_location.has_value();
      events.append(event);
    }
  }

  if (opts.cache_segments && has_code_locations) {
    std::cerr << "Warning: segment caching is disabled for attributed traces "
                 "to preserve per-code-location metrics.\n";
    opts.cache_segments = false;
  }

  const size_t event_count = events.size();
  // A valid runtime can sample every event out. Its trailer still proves
  // that the capture channel worked and records what the program observed.
  if (opts.require_events && event_count == 0 && !trace_parser.manifest().end) {
    std::cerr << "No trace events received. Rebuild the binary with the current runtime"
                 " or use cache-explore run --legacy-stdout for older binaries.\n";
    return 2;
  }
  bool multicore = threads.size() > 1;
  if (multicore && (opts.victim_lines || opts.placement)) throw std::invalid_argument("Placement and victim experiments require a single-thread trace");
  if (multicore && !opts.lab.empty()) {
    std::cerr << "Hardware Lab sensitivity does not support multithreaded traces yet; no overrides were silently ignored.\n";
    return 2;
  }
  if (num_cores == 0) {
    num_cores = multicore ? std::min((int)threads.size(), 8) : 1;
  }

  if (multicore) {
    // Multi-core mode with coherence and false sharing detection
    MultiCoreTraceProcessor processor(num_cores, cfg.l1_data, cfg.l2, cfg.l3,
                                       prefetch_policy, prefetch_degree);
    if (fast_mode) {
      processor.set_fast_mode(true);
    }

    if (verbose && !json_output) {
      processor.set_event_callback([](const EventResult &r) {
        std::cout << (r.l1_hit ? "L1_HIT" : r.l2_hit ? "L2_HIT" : r.l3_hit ? "L3_HIT" : r.peer_fill ? "PEER_FILL" : "MISS")
                  << " 0x" << std::hex << r.address << std::dec;
        if (!r.file.empty())
          std::cout << " " << r.file << ":" << r.line;
        std::cout << "\n";
      });
    }

    const auto seg_cache_accumulated = process_batch(processor, events, opts);
    auto stats = processor.get_stats();

    // Apply deltas from cache hits (segments that were skipped during simulation)
    if (seg_cache_accumulated.l1d_hits || seg_cache_accumulated.l1d_misses ||
        seg_cache_accumulated.l2_hits  || seg_cache_accumulated.l2_misses) {
      if (!stats.l1_per_core.empty()) {
        stats.l1_per_core[0].hits   += seg_cache_accumulated.l1d_hits;
        stats.l1_per_core[0].misses += seg_cache_accumulated.l1d_misses;
      }
      stats.l2.hits   += seg_cache_accumulated.l2_hits;
      stats.l2.misses += seg_cache_accumulated.l2_misses;
      stats.l3.hits   += seg_cache_accumulated.l3_hits;
      stats.l3.misses += seg_cache_accumulated.l3_misses;
      stats.coherence_invalidations += seg_cache_accumulated.coherence_invalidations;
      stats.modified_forwards += seg_cache_accumulated.modified_forwards;
      stats.peer_fills += seg_cache_accumulated.peer_fills;
    }

    auto hot = processor.get_hot_lines(flamegraph_output ? 20 : 10);  // More lines for flamegraph
    auto false_sharing = processor.get_cache_system().get_false_sharing_reports(json_output);

    if (flamegraph_output) {
      output_flamegraph_svg(hot, config_name + " (multi-core)");
      return 0;
    }

    if (json_output) {
      std::cout << "{\n";
      std::cout << "  \"config\": \"" << JsonOutput::escape(config_name) << "\",\n";
      JsonOutput::write_profile_metadata(std::cout, profile, cfg,
                                         ArgParser::prefetch_policy_name(prefetch_policy),
                                         prefetch_degree, num_cores, true);
      std::cout << ",\n";
      std::cout << "  \"multicore\": true,\n";
      std::cout << "  \"cores\": " << num_cores << ",\n";
      std::cout << "  \"threads\": " << threads.size() << ",\n";
      std::cout << "  \"events\": " << event_count << ",\n";

      write_multicore_analysis(std::cout, opts, processor, stats, hot, false_sharing, seg_cache_accumulated);
      std::cout << ",\n";
      JsonOutput::write_false_sharing(std::cout, false_sharing);

      // Output L1 cache state for visualization
      if (trace_parser.manifest().version == 2) {
        std::cout << ",\n  ";
        JsonOutput::write_binary_attribution(
            std::cout, trace_parser.manifest(), processor.get_code_hotspots(), cfg);
      }
      if (opts.expect_trace_end) {
        std::cout << ",\n  ";
        JsonOutput::write_trace_completeness(std::cout, trace_parser.manifest(), event_count);
      }

      std::cout << ",\n  \"cacheState\": {\"l1d\": [";
      const auto& cache_sys = processor.get_cache_system();
      for (int core = 0; core < num_cores; core++) {
        const CacheLevel* l1 = cache_sys.get_l1_cache(core);
        if (l1) {
          JsonOutput::write_cache_state(std::cout, *l1, core, core == 0);
        }
      }
      std::cout << "]}\n";

      std::cout << "}\n";
    } else {
      std::cout << "\n=== Multi-Core Cache Simulation ===\n";
      std::cout << "Config: " << config_name << "\n";
      std::cout << "Cores: " << num_cores << ", Threads: " << threads.size() << "\n";
      std::cout << "Events: " << event_count << "\n\n";

      CacheStats l1_total;
      for (const auto &l1 : stats.l1_per_core) {
        l1_total.hits += l1.hits;
        l1_total.misses += l1.misses;
        l1_total.writebacks += l1.writebacks;
      }

      std::cout << "Level     Hits       Misses     Hit Rate   Writebacks\n";
      std::cout << "-------   --------   --------   --------   ----------\n";

      auto print_level = [](const char *name, const CacheStats &s) {
        std::cout << std::left << std::setw(10) << name
                  << std::setw(11) << s.hits
                  << std::setw(11) << s.misses
                  << std::fixed << std::setprecision(1) << (s.hit_rate() * 100) << "%"
                  << std::setw(8) << ""
                  << s.writebacks << "\n";
      };

      print_level("L1", l1_total);
      print_level("L2", stats.l2);
      print_level("L3", stats.l3);

      std::cout << "\n=== Coherence ===\n";
      std::cout << "Invalidations: " << stats.coherence_invalidations << "\n";

      if (stats.false_sharing_limited)
        std::cerr << "Warning: false sharing history limit reached. Some lines may be missing.\n";
      if (!false_sharing.empty()) {
        std::cout << "\n=== FALSE SHARING DETECTED ===\n";
        for (const auto &fs : false_sharing) {
          std::cout << "Cache line 0x" << std::hex << fs.cache_line_addr << std::dec << ":\n";
          std::unordered_set<uint32_t> threads_involved;
          for (const auto &a : fs.accesses) {
            threads_involved.insert(a.thread_id);
          }
          std::cout << "  Threads involved: ";
          bool first = true;
          for (uint32_t t : threads_involved) {
            if (!first) std::cout << ", ";
            std::cout << "T" << t;
            first = false;
          }
          std::cout << "\n";

          // Show first few accesses
          int shown = 0;
          for (const auto &a : fs.accesses) {
            if (shown >= 4) {
              std::cout << "  ... and " << (fs.total_accesses - 4) << " more accesses\n";
              break;
            }
            std::cout << "  T" << a.thread_id << " " << (a.is_write ? "WRITE" : "READ")
                      << " offset " << a.byte_offset;
            if (!a.file.empty()) {
              std::cout << " (" << a.file << ":" << a.line << ")";
            }
            std::cout << "\n";
            shown++;
          }
        }
      }

      if (!hot.empty()) {
        std::cout << "\n=== Hottest Lines ===\n";
        for (const auto &s : hot) {
          std::cout << s.file << ":" << s.line << " - "
                    << s.misses << " misses, "
                    << s.threads.size() << " thread(s)\n";
        }
      }
    }
  } else {
    // Single-core mode (original behavior)
    TraceProcessor processor(cfg);
    if (fast_mode) {
      processor.set_fast_mode(true);
    }
    if (prefetch_policy != PrefetchPolicy::NONE) {
      processor.enable_prefetching(prefetch_policy, prefetch_degree);
    }

    if (verbose && !json_output) {
      processor.set_event_callback([](const EventResult &r) {
        std::cout << (r.l1_hit ? "L1_HIT" : r.l2_hit ? "L2_HIT" : r.l3_hit ? "L3_HIT" : r.peer_fill ? "PEER_FILL" : "MISS")
                  << " 0x" << std::hex << r.address << std::dec;
        if (!r.file.empty())
          std::cout << " " << r.file << ":" << r.line;
        std::cout << "\n";
      });
    }

    const auto sc_accumulated = process_batch(processor, events, opts);
    auto stats = processor.get_stats();

    // Apply deltas from cache hits
    if (sc_accumulated.l1d_hits || sc_accumulated.l1d_misses ||
        sc_accumulated.l2_hits  || sc_accumulated.l2_misses) {
      stats.l1d.hits   += sc_accumulated.l1d_hits;
      stats.l1d.misses += sc_accumulated.l1d_misses;
      stats.l1i.hits   += sc_accumulated.l1i_hits;
      stats.l1i.misses += sc_accumulated.l1i_misses;
      stats.l2.hits    += sc_accumulated.l2_hits;
      stats.l2.misses  += sc_accumulated.l2_misses;
      stats.l3.hits    += sc_accumulated.l3_hits;
      stats.l3.misses  += sc_accumulated.l3_misses;
    }
    auto hot = processor.get_hot_lines(20);  // Get more for flamegraph

    if (flamegraph_output) {
      output_flamegraph_svg(hot, config_name);
      return 0;
    }

    if (json_output) {
      std::cout << "{\n";
      std::cout << "  \"config\": \"" << JsonOutput::escape(config_name) << "\",\n";
      JsonOutput::write_profile_metadata(std::cout, profile, cfg,
                                         ArgParser::prefetch_policy_name(prefetch_policy),
                                         prefetch_degree, num_cores);
      std::cout << ",\n";
      std::cout << "  \"events\": " << event_count << ",\n";
      if (!opts.cache_segments) {
        auto summary = processor.get_bottleneck_summary();
        const auto &end = trace_parser.manifest().end;
        if (opts.expect_trace_end &&
            (!end || end->events_emitted != event_count ||
             end->events_observed != end->events_emitted))
          summary.confidence = "low";
        if (!event_count)
          summary.reason = "No trace events available for a diagnosis.";
        JsonOutput::write_bottleneck_summary(std::cout, summary);
        std::cout << ",\n";
      }

      JsonOutput::write_cache_config(std::cout, cfg);
      std::cout << "  \"levels\": {\n";
      JsonOutput::write_cache_stats(std::cout, "l1d", stats.l1d, false);
      JsonOutput::write_cache_stats(std::cout, "l1i", stats.l1i, false);
      JsonOutput::write_cache_stats(std::cout, "l2", stats.l2, false);
      JsonOutput::write_cache_stats(std::cout, "l3", stats.l3, true);

      std::cout << "  },\n";

      JsonOutput::write_tlb_stats(std::cout, with_skipped_segments(
          processor.get_cache_system().get_tlb_stats(), sc_accumulated));
      JsonOutput::write_timing_stats(std::cout, stats.timing,
          stats.l1d.total_accesses() + stats.l1i.total_accesses(),
          processor.get_cache_system().get_latency_config());
      JsonOutput::write_hot_lines(std::cout, processor.get_reported_lines(10), !opts.cache_segments);
      if (!opts.cache_segments) {
        JsonOutput::write_source_annotations(
            std::cout, processor.get_source_annotations(12));
        std::cout << ",\n";
      }

      JsonOutput::write_suggestions(std::cout, OptimizationSuggester::analyze(hot, stats.l1d, stats.l2));
      if (prefetch_policy != PrefetchPolicy::NONE) {
        JsonOutput::write_prefetch_stats(std::cout, ArgParser::prefetch_policy_name(prefetch_policy),
                                         prefetch_degree, processor.get_prefetch_stats());
      }
      write_advanced_stats(std::cout, processor);

      std::cout << ",\n";
      if (opts.cache_segments) {
        JsonOutput::write_execution_unavailable(
            std::cout,
            "Execution-engine estimates are disabled when segment caching is enabled.");
        std::cout << ",\n";
        JsonOutput::write_execution_subsystem_unavailable(
            std::cout,
            "Execution-engine estimates are disabled when segment caching is enabled.");
      } else {
        const auto branch_stats = processor.get_branch_prediction_stats();
        const auto hot_branches = processor.get_branch_hot_mispredicts(10);
        const auto pipeline_stats = processor.get_pipeline_stats();
        JsonOutput::write_execution_stats(
            std::cout, branch_stats, hot_branches, pipeline_stats);
        std::cout << ",\n";
        JsonOutput::write_execution_subsystem_stats(
            std::cout, branch_stats, hot_branches, pipeline_stats, &processor);
      }

      // Output L1 cache state for visualization (single core = core 0)
      if (trace_parser.manifest().version == 2) {
        std::cout << ",\n  ";
        JsonOutput::write_binary_attribution(
            std::cout, trace_parser.manifest(), processor.get_code_hotspots(), cfg);
      }
      if (opts.expect_trace_end) {
        std::cout << ",\n  ";
        JsonOutput::write_trace_completeness(std::cout, trace_parser.manifest(), event_count);
      }

      std::cout << ",\n  \"cacheState\": {\"l1d\": [";
      const auto& cache_sys = processor.get_cache_system();
      JsonOutput::write_cache_state(std::cout, cache_sys.get_l1d(), 0, true, false);  // false = single-core mode
      std::cout << "]}";
      if (opts.victim_lines)
        std::cout << ",\"victimCache\":{\"lines\":" << opts.victim_lines
                  << ",\"hits\":" << cache_sys.get_victim_hits()
                  << ",\"misses\":" << cache_sys.get_victim_misses()
                  << ",\"timingClass\":\"L2\"}";

      std::cout << "\n}\n";
    } else {
      std::cout << "\n=== Cache Simulation Results ===\n";
      std::cout << "Config: " << config_name << "\n";
      std::cout << "Events: " << event_count << "\n\n";

      std::cout << "Level     Hits       Misses     Hit Rate   Writebacks\n";
      std::cout << "-------   --------   --------   --------   ----------\n";

      auto print_level = [](const char *name, const CacheStats &s) {
        std::cout << std::left << std::setw(10) << name
                  << std::setw(11) << s.hits
                  << std::setw(11) << s.misses
                  << std::fixed << std::setprecision(1) << (s.hit_rate() * 100) << "%"
                  << std::setw(8) << ""
                  << s.writebacks << "\n";
      };

      print_level("L1d", stats.l1d);
      print_level("L1i", stats.l1i);
      print_level("L2", stats.l2);
      print_level("L3", stats.l3);

      if (!hot.empty()) {
        std::cout << "\n=== Hottest Lines ===\n";
        for (const auto &s : hot) {
          std::cout << s.file << ":" << s.line << " - "
                    << s.misses << " misses\n";
        }
      }

      // Execution-engine model: branch prediction + estimated OoO pipeline.
      if (opts.cache_segments) {
        std::cout << "\n=== Execution Engine (estimated) ===\n";
        std::cout << "Unavailable when segment caching is enabled.\n";
      } else {
        auto bp = processor.get_branch_prediction_stats();
        auto pipe = processor.get_pipeline_stats();
        if (bp.total > 0 || pipe.instructions > 0) {
          std::cout << "\n=== Execution Engine (estimated) ===\n";
          if (pipe.instructions > 0) {
            std::cout << "Instructions: " << pipe.instructions
                      << "   Cycles: " << pipe.total_cycles()
                      << std::fixed << std::setprecision(2)
                      << "   IPC: " << pipe.ipc()
                      << "   CPI: " << pipe.cpi() << "\n";
            std::cout << "Stall cycles  base=" << pipe.base_cycles
                      << "  frontend=" << pipe.frontend_stall_cycles
                      << "  L2=" << pipe.l2_stall_cycles
                      << "  L3=" << pipe.l3_stall_cycles
                      << "  DRAM=" << pipe.dram_stall_cycles
                      << "  branch=" << pipe.branch_stall_cycles << "\n";
          }
          if (bp.total > 0) {
            std::cout << "Branches: " << bp.total
                      << "   Mispredicts: " << bp.mispredictions
                      << std::fixed << std::setprecision(2)
                      << "   Accuracy: " << (bp.accuracy() * 100) << "%\n";
            auto hot_br = processor.get_branch_hot_mispredicts(5);
            bool printed = false;
            for (const auto &s : hot_br) {
              if (s.mispredictions == 0)
                continue;
              if (!printed) {
                std::cout << "Most-mispredicted branches:\n";
                printed = true;
              }
              std::cout << "  " << s.file << ":" << s.line << " - "
                        << s.mispredictions << "/" << s.total << " ("
                        << std::fixed << std::setprecision(1)
                        << (s.misprediction_rate() * 100) << "%)\n";
            }
          }
        }
      }
    }
  }

  return 0;
}

int main(int argc, char *argv[]) {
  // Simulation helpers reject unsafe inputs (for example an access spanning
  // too many cache lines) by throwing; report them instead of aborting.
  try {
    return run_simulator(argc, argv);
  } catch (const std::exception &error) {
    std::cout << std::flush;
    std::cerr << "Error: " << error.what() << "\n";
    return 2;
  }
}
