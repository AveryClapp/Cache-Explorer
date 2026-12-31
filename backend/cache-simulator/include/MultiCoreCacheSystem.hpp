#pragma once

#include <deque>
#include <memory>
#include <optional>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "../profiles/CacheConfig.hpp"
#include "CacheLevel.hpp"
#include "CacheStats.hpp"
#include "CoherenceController.hpp"
#include "Prefetcher.hpp"
#include "TLB.hpp"

struct FalseSharingEvent {
  uint64_t cache_line_addr;
  std::string file;
  uint32_t line;
  uint32_t thread_id;
  bool is_write;
  uint64_t repeats = 1;
  uint32_t byte_offset;

  FalseSharingEvent() = default;
  FalseSharingEvent(uint64_t address, const std::string &name, uint32_t source_line,
                    uint32_t thread, bool write, uint32_t offset, uint8_t count = 1)
      : cache_line_addr(address), file(name), line(source_line), thread_id(thread),
        is_write(write), repeats(count), byte_offset(offset) {}
};

struct FalseSharingReport {
  uint64_t cache_line_addr;
  std::vector<FalseSharingEvent> accesses;
  uint64_t total_accesses = 0;
  uint32_t invalidation_count = 0;
  // Accesses after the fixed sample window, grouped by thread.
  std::vector<FalseSharingEvent> overflow;
};

struct MultiCoreStats {
  std::vector<CacheStats> l1_per_core;
  CacheStats l2;
  CacheStats l3;
  uint64_t coherence_invalidations = 0;
  uint64_t modified_forwards = 0, peer_fills = 0;
  uint64_t false_sharing_events = 0;
  bool false_sharing_limited = false;
  [[nodiscard]] CacheStats combined_l1() const {
    CacheStats sum;
    for (const auto &cache : l1_per_core) sum += cache;
    return sum;
  }
  std::vector<PrefetchStats> prefetch_per_core;  // Per-core prefetch statistics
};

struct MultiCoreAccessResult {
  bool l1_hit;
  bool l2_hit;
  bool l3_hit;
  bool memory_access;
  bool peer_fill = false;
};

class MultiCoreCacheSystem {
private:
  int num_cores;
  std::vector<std::unique_ptr<CacheLevel>> l1_caches;
  std::vector<std::unique_ptr<Prefetcher>> prefetchers;  // Per-core prefetchers
  std::vector<std::unique_ptr<TLB>> dtlbs;  // Per-core data TLBs
  CacheLevel l2;
  std::optional<CacheLevel> l3_;  // Optional L3 (some CPUs like RPi4 don't have L3)
  CoherenceController coherence;

  // Helper to check if L3 exists
  [[nodiscard]] bool has_l3() const { return l3_.has_value(); }

  PrefetchPolicy prefetch_policy = PrefetchPolicy::NONE;
  int prefetch_degree = 2;

  std::unordered_map<uint32_t, int> thread_to_core;
  int next_core = 0;

  struct LineAccess {
    uint32_t thread_id;
    uint32_t byte_offset;
    bool is_write;
    uint8_t repeats;
    uint32_t line;
    std::string file;
  };
  struct LineHistory {
    std::vector<LineAccess> samples;
    std::unique_ptr<std::unordered_map<uint32_t, FalseSharingEvent>> overflow;
    std::vector<std::pair<int, uint64_t>> invalidations;
    uint64_t total_accesses = 0, invalidating_writes = 0, invalidated_copies = 0;
    void record(uint32_t thread, uint32_t offset, bool write, std::string_view file, uint32_t line);
    template<class Visit> void for_each_sample(Visit visit) const {
      for (const auto &a : samples) visit(a);
      if (overflow) for (const auto &entry : *overflow) visit(entry.second);
    }
    bool multiple_threads = false;
    bool multiple_offsets = false;
    bool has_write = false;
    bool deferred = false;
  };
  static constexpr size_t max_tracked_lines = 65536;
  static constexpr size_t max_samples_per_line = 64;
  static_assert(max_samples_per_line > 1 && max_samples_per_line <= UINT8_MAX);
  static constexpr size_t max_tracked_threads = 65536;
  static constexpr size_t max_prefetched_lines_per_core = 65536;
  std::unordered_map<uint64_t, LineHistory> line_accesses;
  std::unordered_set<uint64_t> false_sharing_lines;
  std::deque<uint64_t> history_order;
  bool false_sharing_limited = false;

  uint64_t coherence_invalidations = 0;
  uint64_t modified_forwards = 0, peer_fills = 0;
  uint32_t line_size;

  // Track prefetched addresses per core to measure usefulness
  std::vector<std::unordered_set<uint64_t>> prefetched_addresses_per_core;

  enum class Access { Read, Write, Prefetch };
  MultiCoreAccessResult access(uint64_t address, uint32_t thread, Access kind,
                               std::string_view file, uint32_t line);
  int get_core_for_thread(uint32_t thread_id);

  uint64_t get_line_address(uint64_t addr) const {
    return addr & ~(static_cast<uint64_t>(line_size) - 1);
  }

  bool restore_from_peer(uint64_t line_addr, bool exclusive);
  void issue_prefetches(int core, uint64_t miss_addr, uint64_t pc = 0);

  LineHistory *track_access_for_false_sharing(uint64_t addr, uint32_t thread_id,
                                       bool is_write, std::string_view file,
                                       uint32_t line);

public:
  MultiCoreCacheSystem(int cores, const CacheConfig &l1_cfg,
                       const CacheConfig &l2_cfg,
                       const CacheConfig &l3_cfg,
                       PrefetchPolicy pf_policy = PrefetchPolicy::NONE,
                       int pf_degree = 2);

  void prefetch(uint64_t address, uint32_t thread_id) {
    access(address, thread_id, Access::Prefetch, {}, 0);
  }

  MultiCoreAccessResult read(uint64_t address, uint32_t thread_id,
                              std::string_view file = "", uint32_t line = 0);

  MultiCoreAccessResult write(uint64_t address, uint32_t thread_id,
                               std::string_view file = "", uint32_t line = 0);

  [[nodiscard]] MultiCoreStats get_stats() const;

  // Get aggregated TLB stats across all cores
  [[nodiscard]] TLBHierarchyStats get_tlb_stats() const;

  // Get TLB stats for a specific core
  [[nodiscard]] TLBStats get_tlb_stats_for_core(int core) const;

  [[nodiscard]] std::vector<FalseSharingReport> get_false_sharing_reports(bool compact = false) const;

  // Consume one retained history at a time without copying the trace into reports.
  template<class Visit> void for_each_sharing_line(Visit visit) const {
    for (auto address : false_sharing_lines) visit(address, line_accesses.at(address));
  }

  [[nodiscard]] int get_num_cores() const { return num_cores; }
  struct Contention {
    uint64_t address, writes, accesses, copies;
    std::vector<uint64_t> by_core, invalidating_by_core;
  };
  std::vector<Contention> contention() const;
  const CoherenceController& get_coherence_controller() const { return coherence; }
  bool has_shared_l3() const { return has_l3(); }
  [[nodiscard]] uint32_t get_line_size() const { return line_size; }

  // MESI state query for testing/debugging
  [[nodiscard]] CoherenceState get_l1_coherence_state(int core, uint64_t address) const;

  [[nodiscard]] bool is_line_in_l1(int core, uint64_t address) const;

  // Cache state access for visualization
  [[nodiscard]] const CacheLevel* get_l1_cache(int core) const;

  // Prefetcher configuration accessors
  [[nodiscard]] PrefetchPolicy get_prefetch_policy() const { return prefetch_policy; }
  [[nodiscard]] int get_prefetch_degree() const { return prefetch_degree; }

  [[nodiscard]] PrefetchStats get_prefetch_stats(int core) const;

  void reset_prefetch_stats();

  // Fast mode: disable expensive 3C miss classification for performance
  void set_fast_mode(bool enable);
};
