#pragma once

#include <optional>
#include <unordered_set>

#include "../profiles/CacheConfig.hpp"
#include "CacheLevel.hpp"
#include "CacheStats.hpp"
#include "InclusionPolicy.hpp"
#include "Prefetcher.hpp"
#include "TLB.hpp"

enum class AccessType { Read, Write, InstructionFetch };

struct SystemAccessResult {
  bool l1_hit;
  bool l2_hit;
  bool l3_hit;
  bool memory_access;
  bool dtlb_hit;   // Data TLB hit
  bool itlb_hit;   // Instruction TLB hit
  std::vector<uint64_t> writebacks;
  int prefetches_issued;  // Number of prefetches triggered by this access
  int cycles;      // Total cycles for this access (for timing model)
  bool victim_hit = false;
};

// Fully associative L1D spill buffer. Promote the requested line before
// inserting its replacement so a swap never spills another dirty line.
class VictimCache {
  struct Line { uint64_t address; bool dirty; };
  std::vector<Line> lines;
  size_t capacity;
  uint64_t hits_ = 0, misses_ = 0;

public:
  explicit VictimCache(size_t n) : capacity(n) {}
  bool enabled() const { return capacity > 0; }
  uint64_t hits() const { return hits_; }
  uint64_t misses() const { return misses_; }
  void reset_stats() { hits_ = misses_ = 0; }
  // No value on a miss. A present value carries the promoted line's dirty bit.
  std::optional<bool> exchange(uint64_t base, const AccessInfo &displaced,
                               std::vector<uint64_t> &writebacks);
};

class CacheSystem {
private:
  InclusionPolicy inclusion_policy;
  CacheLevel l1d;
  CacheLevel l1i;
  CacheLevel l2;
  std::optional<CacheLevel> l3_;  // Optional L3 (some CPUs like RPi4 don't have L3)
  TLB dtlb;  // Data TLB
  TLB itlb;  // Instruction TLB
  Prefetcher prefetcher;
  bool prefetch_enabled;
  bool tlb_enabled;
  std::unordered_set<uint64_t> prefetched_addresses;  // Track prefetched lines
  LatencyConfig latency_config;  // Timing configuration
  TimingStats timing_stats;      // Accumulated timing statistics

  bool handle_inclusive_eviction(uint64_t evicted_addr, CacheLevel &from_level);
  void demote(AccessInfo displaced, std::vector<uint64_t> &writebacks);
  VictimCache victims;
  SystemAccessResult access_hierarchy(uint64_t address, bool is_write,
                                       CacheLevel &l1, TLB &tlb, uint64_t pc = 0);
  void issue_prefetches(const std::vector<uint64_t> &addrs, std::vector<uint64_t> &writebacks);

  // Helper to check if L3 exists
  [[nodiscard]] bool has_l3() const { return l3_.has_value(); }

public:
  CacheSystem(const CacheHierarchyConfig &cfg)
      : inclusion_policy(cfg.inclusion_policy), l1d(cfg.l1_data),
        l1i(cfg.l1_inst), l2(cfg.l2),
        l3_(cfg.l3.is_valid() ? std::optional<CacheLevel>(cfg.l3) : std::nullopt),
        dtlb(cfg.dtlb),
        itlb(cfg.itlb),
        prefetcher(PrefetchPolicy::NONE, 2, cfg.l1_data.line_size),
        prefetch_enabled(false), tlb_enabled(true),
        latency_config(cfg.latency), timing_stats(), victims(cfg.victim_lines) {}

  uint64_t get_victim_hits() const { return victims.hits(); }
  uint64_t get_victim_misses() const { return victims.misses(); }

  SystemAccessResult read(uint64_t address, uint64_t pc = 0);
  SystemAccessResult write(uint64_t address, uint64_t pc = 0);
  SystemAccessResult fetch(uint64_t address, uint64_t pc = 0);

  // Prefetching control
  void enable_prefetching(PrefetchPolicy policy, int degree = 2);
  void disable_prefetching();
  [[nodiscard]] bool is_prefetching_enabled() const { return prefetch_enabled; }
  [[nodiscard]] const PrefetchStats &get_prefetch_stats() const { return prefetcher.get_stats(); }

  [[nodiscard]] HierarchyStats get_stats() const;
  void reset_stats();

  [[nodiscard]] const CacheLevel &get_l1d() const { return l1d; }
  [[nodiscard]] const CacheLevel &get_l1i() const { return l1i; }
  [[nodiscard]] const CacheLevel &get_l2() const { return l2; }
  [[nodiscard]] const std::optional<CacheLevel> &get_l3() const { return l3_; }

  // TLB access
  [[nodiscard]] const TLB &get_dtlb() const { return dtlb; }
  [[nodiscard]] const TLB &get_itlb() const { return itlb; }
  [[nodiscard]] TLBHierarchyStats get_tlb_stats() const {
    return {dtlb.get_stats(), itlb.get_stats(), {}};
  }
  void enable_tlb() { tlb_enabled = true; }
  void disable_tlb() { tlb_enabled = false; }
  [[nodiscard]] bool is_tlb_enabled() const { return tlb_enabled; }

  [[nodiscard]] InclusionPolicy get_inclusion_policy() const { return inclusion_policy; }
  [[nodiscard]] PrefetchPolicy get_prefetch_policy() const { return prefetcher.get_policy(); }

  // Timing stats access
  [[nodiscard]] const TimingStats& get_timing_stats() const { return timing_stats; }
  [[nodiscard]] const LatencyConfig& get_latency_config() const { return latency_config; }
  void set_latency_config(const LatencyConfig& cfg) { latency_config = cfg; }

  // Fast mode: disable expensive 3C miss classification for performance
  void set_fast_mode(bool enable) {
    l1d.set_track_3c_misses(!enable);
    l1i.set_track_3c_misses(!enable);
    l2.set_track_3c_misses(!enable);
    if (l3_.has_value()) {
      l3_->set_track_3c_misses(!enable);
    }
  }
};
