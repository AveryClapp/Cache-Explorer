#pragma once

#include <ostream>
#include <string>
#include <string_view>
#include <vector>

#include "../profiles/CacheConfig.hpp"
#include "ArgParser.hpp"
#include "CacheLevel.hpp"
#include "CacheStats.hpp"
#include "MultiCoreCacheSystem.hpp"
#include "MultiCoreTraceProcessor.hpp"
#include "OptimizationSuggester.hpp"
#include "Prefetcher.hpp"
#include "TLB.hpp"
#include "TraceParser.hpp"
#include "TraceProcessor.hpp"

/**
 * JsonOutput - Utility class for generating JSON output from cache simulation results.
 *
 * This class provides static methods for formatting various cache simulation
 * statistics and data structures as JSON. It handles:
 * - String escaping for JSON compliance
 * - Cache level statistics formatting
 * - Cache state visualization data
 * - TLB statistics
 * - Timing statistics
 * - Hot line reports (single-core and multi-core)
 * - Optimization suggestions
 * - False sharing reports
 * - Prefetch statistics
 * - Streaming mode output (start, progress, complete messages)
 */
class JsonOutput {
public:
    // ========== Utility Functions ==========

    /**
     * Escape special characters in a string for JSON compliance.
     * Handles: " and \ characters
     */
    [[nodiscard]] static std::string escape(std::string_view s);

    /**
     * Get single-character representation of MESI coherence state.
     * M = Modified, E = Exclusive, S = Shared, I = Invalid
     */
    [[nodiscard]] static const char* coherence_state_char(CoherenceState state);

    // ========== Cache State Visualization ==========

    /**
     * Write L1 cache state for visualization as JSON.
     * Outputs set/way/valid/tag/state information for each cache line.
     *
     * @param out Output stream
     * @param cache The cache level to visualize
     * @param core Core number (for multi-core systems)
     * @param first Whether this is the first cache in an array (controls comma prefix)
     * @param multicore If true, use actual coherence state; if false, derive from dirty bit
     */
    static void write_cache_state(std::ostream& out, const CacheLevel& cache,
                                  int core, bool first, bool multicore = true);

    // ========== Cache Statistics ==========

    /**
     * Write statistics for a single cache level as JSON.
     * Includes hits, misses, hit rate, writebacks, and 3C miss breakdown.
     *
     * @param out Output stream
     * @param name Cache level name (e.g., "l1d", "l2", "l3")
     * @param stats The cache statistics
     * @param last Whether this is the last level (controls trailing comma)
     */
    static void write_cache_stats(std::ostream& out, const char* name,
                                  const CacheStats& stats, bool last = false);

    // ========== TLB Statistics ==========

    /**
     * Write TLB hierarchy statistics as JSON.
     * Includes DTLB and ITLB stats with hit/miss counts and rates.
     */
    static void write_tlb_stats(std::ostream& out, const TLBHierarchyStats& stats);

    // ========== Timing Statistics ==========

    /**
     * Write timing statistics as JSON.
     * Includes total cycles, average latency, and breakdown by cache level.
     *
     * @param out Output stream
     * @param timing The timing statistics
     * @param total_accesses Total number of accesses for average calculation
     * @param latency The latency configuration used
     */
    static void write_timing_stats(std::ostream& out, const TimingStats& timing,
                                   uint64_t total_accesses,
                                   const LatencyConfig& latency);

    /**
     * Write timing statistics for multi-core mode (calculated from stats).
     * Uses raw L1/L2/L3 hit counts and latency config to compute cycles.
     */
    static void write_timing_stats_multicore(std::ostream& out,
                                              const CacheStats& l1_total,
                                              const CacheStats& l2,
                                              const CacheStats& l3,
                                              const LatencyConfig& latency);

    // ========== Execution Engine Statistics ==========

    /**
     * Write estimated execution-engine statistics as JSON.
     * Includes branch prediction and analytical OoO pipeline estimates.
     */
    static void write_execution_stats(std::ostream& out,
                                      const BranchPredictionStats& branch,
                                      const std::vector<BranchSiteStats>& hot_branches,
                                      const PipelineStats& pipeline);

    /**
     * Write an execution-engine object when the model is unavailable for the
     * current processing mode.
     */
    static void write_execution_unavailable(std::ostream& out,
                                            std::string_view reason);

    /**
     * Write additive Hardware Explorer subsystem output for execution stats.
     */
    static void write_execution_subsystem_stats(std::ostream& out,
                                                const BranchPredictionStats& branch,
                                                const std::vector<BranchSiteStats>& hot_branches,
                                                const PipelineStats& pipeline,
                                                const TraceProcessor* processor = nullptr);
    static void write_memory_observations(std::ostream& out, const TraceProcessor& processor);

    /**
     * Write unavailable execution subsystem output.
     */
    static void write_execution_subsystem_unavailable(std::ostream& out,
                                                      std::string_view reason,
                                                      const MultiCoreCacheSystem* cache = nullptr);
    static void write_topology(std::ostream& out, const MultiCoreCacheSystem* cache, bool has_l3);

    /**
     * Write top-level bottleneck summary.
     */
    static void write_bottleneck_summary(std::ostream& out,
                                         const BottleneckSummary& summary);

    /**
     * Write source-level hardware annotations.
     */
    static void write_source_annotations(std::ostream& out,
                                         const std::vector<SourceAnnotation>& annotations);

    // ========== Hot Lines ==========

    /**
     * Write single-core hot lines report as JSON array.
     */
    static void write_hot_lines(std::ostream& out, const std::vector<SourceStats>& hot,
                                bool include_execution = true);

    /**
     * Write multi-core hot lines report as JSON array.
     * Includes thread count per location.
     */
    static void write_hot_lines_multicore(std::ostream& out,
                                          const std::vector<MultiCoreSourceStats>& hot);

    /**
     * Write v2 capture provenance, image identities, and code hotspots.
     * This is omitted by callers for v1 traces so legacy result fields remain
     * byte-for-byte compatible.
     */
    static void write_binary_attribution(
        std::ostream& out, const TraceManifest& manifest,
        const std::vector<CodeHotspot>& hotspots,
        const CacheHierarchyConfig& config);

    /**
     * Write "traceCompleteness" for LLVM runtime traces (--expect-trace-end).
     * endMarker=false means the program terminated abnormally; the counts
     * then fall back to the events actually parsed.
     */
    static void write_trace_completeness(std::ostream& out,
                                         const TraceManifest& manifest,
                                         size_t events_parsed);

    // ========== Optimization Suggestions ==========

    /**
     * Write optimization suggestions as JSON array.
     */
    static void write_suggestions(std::ostream& out,
                                  const std::vector<OptimizationSuggestion>& suggestions);

    // ========== False Sharing ==========

    /**
     * Write false sharing reports as JSON array.
     * Includes detailed per-thread access information.
     */
    static void write_false_sharing(std::ostream& out,
                                    const std::vector<FalseSharingReport>& reports);

    /**
     * Write compact false sharing reports as JSON array (for streaming mode).
     */
    static void write_false_sharing_compact(std::ostream& out,
                                            const std::vector<FalseSharingReport>& reports);

    // ========== Prefetch Statistics ==========

    /**
     * Write prefetch statistics as JSON object.
     *
     * @param out Output stream
     * @param policy_name Name of the prefetch policy
     * @param degree Prefetch degree
     * @param stats The prefetch statistics
     */
    static void write_prefetch_stats(std::ostream& out, std::string_view policy_name,
                                     int degree, const PrefetchStats& stats);

    // ========== Cache Configuration ==========

    /**
     * Write cache configuration as JSON object.
     */
    static void write_cache_config(std::ostream& out, const CacheHierarchyConfig& cfg);

    /**
     * Write hardware profile metadata as JSON.
     */
    static void write_profile_metadata(std::ostream& out,
                                       const HardwareProfileMetadata& profile);

    /**
     * Write hardware profile metadata plus modeled hardware parameters as JSON.
     */
    static void write_profile_metadata(std::ostream& out,
                                       const HardwareProfileMetadata& profile,
                                       const CacheHierarchyConfig& cfg,
                                       std::string_view prefetch_policy_name,
                                       int prefetch_degree,
                                       int active_cores, bool shared_hierarchy = false);

    // ========== Coherence Statistics ==========

    /**
     * Write coherence statistics as JSON object.
     */
    static void write_coherence_stats(std::ostream& out, uint64_t invalidations,
                                      uint64_t false_sharing_events, bool limited = false, uint64_t forwards = 0);

    // ========== Streaming Mode Messages ==========

    /**
     * Write streaming mode start message.
     */
    static void write_stream_start(std::ostream& out, std::string_view config_name,
                                   bool multicore);

    /**
     * Timeline event for streaming progress updates.
     */
    struct TimelineEvent {
        size_t index;
        bool is_write;
        uint32_t line_size;
        std::vector<uint8_t> hit_levels;  // One per cache-line access, 1=L1 ... 4=memory
        uint64_t address;
        std::string file;
        uint32_t line;
    };

    /**
     * Write streaming mode progress message.
     */
    static void write_stream_progress(std::ostream& out, size_t event_count,
                                      size_t thread_count, const CacheStats& l1_total,
                                      const CacheStats& l2, const CacheStats& l3,
                                      uint64_t coherence_invalidations,
                                      const std::vector<TimelineEvent>& timeline);
};
