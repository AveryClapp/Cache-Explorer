#pragma once

#include <functional>
#include <memory>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "AdvancedStats.hpp"
#include "CodeHotspot.hpp"
#include "MemoryAccess.hpp"
#include "MultiCoreCacheSystem.hpp"
#include "SourceRows.hpp"
#include "TraceEvent.hpp"

struct MultiCoreSourceStats {
  std::string file;
  uint32_t line;
  uint64_t hits = 0;
  uint64_t misses = 0;
  std::unordered_set<uint32_t> threads;
  uint64_t total() const { return hits + misses; }
  double miss_rate() const { return total() ? (double)misses / total() : 0; }
};

class MultiCoreTraceProcessor {
private:
  MultiCoreCacheSystem cache;
  // Most source lines are touched by a single thread. Allocate a set only
  // for shared lines and materialize the public thread sets for winners.
  struct SourceRow {
    std::string_view file;
    uint32_t line, first_thread;
    uint64_t hits = 0, misses = 0;
    std::unique_ptr<std::unordered_set<uint32_t>> other_threads;
  };
  SourceRows<SourceRow> source_stats;
  std::unordered_set<uint32_t> seen_threads;
  std::function<void(const EventResult &)> event_callback;
  CodeHotspotTracker code_hotspots;

  AccessTracker accesses;

  void process_line_access(const TraceEvent &event, uint64_t line_addr,
                           uint64_t access_addr, bool is_write);

public:
  MultiCoreTraceProcessor(int num_cores, const CacheConfig &l1_cfg,
                          const CacheConfig &l2_cfg,
                          const CacheConfig &l3_cfg,
                          PrefetchPolicy prefetch_policy = PrefetchPolicy::NONE,
                          int prefetch_degree = 2);

  void set_event_callback(std::function<void(const EventResult &)> cb);

  // Process a trace event through the cache system
  void process(const TraceEvent &event);

  [[nodiscard]] MultiCoreStats get_stats() const { return cache.get_stats(); }

  // Get the hottest source lines by miss count
  [[nodiscard]] std::vector<MultiCoreSourceStats> get_hot_lines(size_t limit = 10) const;
  [[nodiscard]] std::vector<CodeHotspot>
  get_code_hotspots(size_t limit = 100) const;

  // Get false sharing reports from the cache system
  [[nodiscard]] std::vector<FalseSharingReport> get_false_sharing_reports() const;

  [[nodiscard]] size_t get_thread_count() const { return seen_threads.size(); }
  [[nodiscard]] int get_num_cores() const { return cache.get_num_cores(); }

  // Access to cache system for visualization
  [[nodiscard]] const MultiCoreCacheSystem& get_cache_system() const { return cache; }

  // Performance: enable fast mode (disables 3C miss classification)
  void set_fast_mode(bool enable) { cache.set_fast_mode(enable); }

  // Advanced instrumentation statistics getters
  [[nodiscard]] const SoftwarePrefetchStats& get_software_prefetch_stats() const { return accesses.software; }
  [[nodiscard]] const VectorStats& get_vector_stats() const { return accesses.vectors; }
  [[nodiscard]] const AtomicStats& get_atomic_stats() const { return accesses.atomics; }
  [[nodiscard]] const MemoryIntrinsicStats& get_memory_intrinsic_stats() const { return accesses.memory; }
};
