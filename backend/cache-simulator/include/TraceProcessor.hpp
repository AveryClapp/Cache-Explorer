#pragma once

#include <functional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "AdvancedStats.hpp"
#include "BranchPredictor.hpp"
#include "CacheSystem.hpp"
#include "CodeHotspot.hpp"
#include "MemoryAccess.hpp"
#include "MemoryEvidence.hpp"
#include "PipelineModel.hpp"
#include "SourceRows.hpp"
#include "TraceEvent.hpp"

struct SourceCounters {
  uint32_t line;
  uint64_t hits = 0;
  uint64_t misses = 0;
  uint64_t memory_misses = 0;  // accesses that missed every cache level
  uint64_t instructions = 0;
  uint64_t memory_stall_cycles = 0;
  uint64_t frontend_stall_cycles = 0;
  uint64_t branch_stall_cycles = 0;
  uint64_t branches = 0;
  uint64_t branch_mispredictions = 0;
  [[nodiscard]] uint64_t total() const { return hits + misses; }
  [[nodiscard]] double miss_rate() const { return total() ? (double)misses / total() : 0; }
  [[nodiscard]] uint64_t total_stall_cycles() const {
    return memory_stall_cycles + frontend_stall_cycles + branch_stall_cycles;
  }
};

struct SourceStats : SourceCounters {
  std::string file;
};

struct SourceAnnotation {
  std::string subsystem;
  std::string severity;
  std::string file;
  uint32_t line = 0;
  std::string label;
  std::string detail;
  uint64_t cycles = 0;
  uint64_t misses = 0;
  uint64_t branch_mispredictions = 0;
  double share = 0.0;
  uint64_t total_source_stall_cycles = 0;
};

struct BottleneckSummary {
  std::string primary_bottleneck = "balanced";
  uint64_t estimated_cycles = 0;
  double bottleneck_share = 0.0;
  std::string confidence = "low";
  std::string reason;
  SourceAnnotation top_source;
  bool has_top_source = false;
};

class TraceBatch;

class TraceProcessor {
private:
  CacheSystem cache;
  BranchPredictor branch_predictor;
  PipelineModel pipeline;
  CodeHotspotTracker code_hotspots;
  MemoryEvidence memory_evidence;
  bool collect_evidence;
  struct SourceRow : SourceCounters {
    std::string_view file;
  };
  SourceRows<SourceRow> source_stats;
  static std::vector<SourceStats> materialize(const std::vector<const SourceRow *> &rows);
  std::function<void(const EventResult &)> event_callback;

  AccessTracker accesses;

  void process_event(const TraceEvent &event);
  // Helper to process a single cache line access
  void process_line_access(const TraceEvent &event, const CacheLineAccess &access,
                           uint32_t instructions);

public:
  explicit TraceProcessor(const CacheHierarchyConfig &cfg, bool collect_evidence = true, unsigned timeline_cycles = 0);

  void set_event_callback(std::function<void(const EventResult &)> cb);

  void enable_prefetching(PrefetchPolicy policy, int degree = 2) { cache.enable_prefetching(policy, degree); }
  void disable_prefetching() { cache.disable_prefetching(); }
  [[nodiscard]] bool is_prefetching_enabled() const { return cache.is_prefetching_enabled(); }
  [[nodiscard]] PrefetchPolicy get_prefetch_policy() const { return cache.get_prefetch_policy(); }
  [[nodiscard]] const PrefetchStats &get_prefetch_stats() const { return cache.get_prefetch_stats(); }

  void process(const TraceEvent &event);
  void drain(TraceBatch &batch);

  [[nodiscard]] HierarchyStats get_stats() const { return cache.get_stats(); }
  const MemoryEvidence& get_memory_evidence() const {
    memory_evidence.snapshot_pending(cache, pipeline);
    return memory_evidence;
  }

  [[nodiscard]] std::vector<SourceStats> get_hot_lines(size_t limit = 10) const;
  // Top lines by each per-line metric (L1 misses, memory misses, stall
  // cycles, branch mispredictions), merged and ordered by L1 misses, so a
  // client can rank by any one of them.
  [[nodiscard]] std::vector<SourceStats>
  get_reported_lines(size_t per_metric = 10) const;
  [[nodiscard]] std::vector<CodeHotspot>
  get_code_hotspots(size_t limit = 100) const;

  void reset();

  // Access to cache system for visualization
  [[nodiscard]] const CacheSystem &get_cache_system() const { return cache; }

  // Performance: enable fast mode (disables 3C miss classification)
  void set_fast_mode(bool enable) { cache.set_fast_mode(enable); }

  // Advanced instrumentation statistics getters
  [[nodiscard]] const SoftwarePrefetchStats &get_software_prefetch_stats() const { return accesses.software; }
  [[nodiscard]] const VectorStats &get_vector_stats() const { return accesses.vectors; }
  [[nodiscard]] const AtomicStats &get_atomic_stats() const { return accesses.atomics; }
  [[nodiscard]] const MemoryIntrinsicStats &get_memory_intrinsic_stats() const { return accesses.memory; }

  // Execution-engine model getters (branch prediction + OoO pipeline)
  [[nodiscard]] const BranchPredictionStats &get_branch_prediction_stats() const { return branch_predictor.stats(); }
  [[nodiscard]] std::vector<BranchSiteStats>
  get_branch_hot_mispredicts(size_t limit = 10) const;
  [[nodiscard]] PipelineStats get_pipeline_stats() const { return pipeline.finish(); }
  [[nodiscard]] BottleneckSummary get_bottleneck_summary() const;
  [[nodiscard]] std::vector<SourceAnnotation>
  get_source_annotations(size_t limit = 12) const;
};
