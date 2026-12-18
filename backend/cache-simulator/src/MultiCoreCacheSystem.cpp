#include "include/MultiCoreCacheSystem.hpp"
#include <iostream>
#include <utility>

MultiCoreCacheSystem::MultiCoreCacheSystem(int cores, const CacheConfig &l1_cfg,
                                           const CacheConfig &l2_cfg,
                                           const CacheConfig &l3_cfg,
                                           PrefetchPolicy pf_policy,
                                           int pf_degree)
    : num_cores(cores), l2(l2_cfg),
      l3_(l3_cfg.is_valid() ? std::optional<CacheLevel>(l3_cfg) : std::nullopt),
      coherence(cores),
      prefetch_policy(pf_policy), prefetch_degree(pf_degree),
      line_size(l1_cfg.line_size) {
  for (int i = 0; i < cores; i++) {
    l1_caches.push_back(std::make_unique<CacheLevel>(l1_cfg));
    coherence.register_cache(i, l1_caches[i].get());
    // Each core gets its own prefetcher with independent state
    prefetchers.push_back(
        std::make_unique<Prefetcher>(pf_policy, pf_degree, l1_cfg.line_size));
    // Each core gets its own DTLB (64 entries, 4-way, 4KB pages)
    dtlbs.push_back(std::make_unique<TLB>(TLBConfig{64, 4, 4096}));
    // Each core tracks its own prefetched addresses for usefulness measurement
    prefetched_addresses_per_core.emplace_back();
  }
}

int MultiCoreCacheSystem::get_core_for_thread(uint32_t thread_id) {
  auto it = thread_to_core.find(thread_id);
  if (it != thread_to_core.end()) {
    return it->second;
  }
  if (thread_to_core.size() >= max_tracked_threads)
    return static_cast<int>(thread_id % static_cast<uint32_t>(num_cores));
  int core = next_core % num_cores;
  thread_to_core[thread_id] = core;
  next_core++;
  return core;
}

void MultiCoreCacheSystem::issue_prefetches(int core, uint64_t miss_addr,
                                            uint64_t pc) {
  if (prefetch_policy == PrefetchPolicy::NONE)
    return;

  auto prefetch_addrs = prefetchers[core]->on_miss(miss_addr, pc);
  for (uint64_t pf_addr : prefetch_addrs) {
    uint64_t line_addr = get_line_address(pf_addr);

    // Don't prefetch if already in L1
    if (l1_caches[core]->is_present(line_addr))
      continue;

    // Prefetch into L1 with appropriate coherence state
    // Check other caches for coherence
    bool others_have_it = false;
    for (int other = 0; other < num_cores; other++) {
      if (other != core && l1_caches[other]->is_present(line_addr)) {
        others_have_it = true;
        break;
      }
    }

    // Install prefetched line as Shared (if others have it) or Exclusive
    CoherenceState pf_state =
        others_have_it ? CoherenceState::Shared : CoherenceState::Exclusive;

    // Fetch into L2/L3 if needed, then L1
    if (!l2.is_present(line_addr)) {
      if (has_l3()) {
        l3_->access(line_addr, false);
      }
      l2.install(line_addr, false);
    }
    l1_caches[core]->install_with_state(line_addr, pf_state);

    // Track this address as prefetched for usefulness measurement
    auto &tracked_prefetches = prefetched_addresses_per_core[core];
    if (tracked_prefetches.size() >= max_prefetched_lines_per_core)
      tracked_prefetches.clear();
    tracked_prefetches.insert(line_addr);
  }
}

void MultiCoreCacheSystem::LineHistory::record(
    uint32_t thread, uint32_t offset, bool write, std::string_view file, uint32_t line) {
  ++total_accesses;
  has_write |= write;
  if (!samples.empty()) {
    const bool other_thread = thread != samples.front().thread_id;
    const bool other_offset = offset != samples.front().byte_offset;
    multiple_threads |= other_thread;
    multiple_offsets |= other_offset;

    // Retain the first 63 samples and the latest differing witness once full.
    // Equal adjacent accesses share a run, expanded only for reported lines.
    if (total_accesses > max_samples_per_line) {
      if (!other_thread && !other_offset) return;
      if (--samples.back().repeats == 0) samples.pop_back();
    }
    auto &last = samples.back();
    if (last.thread_id == thread && last.byte_offset == offset && last.is_write == write &&
        last.line == line && last.file == file) {
      ++last.repeats;
      return;
    }
  }
  samples.push_back({thread, offset, write, 1, line, std::string(file)});
}

void MultiCoreCacheSystem::track_access_for_false_sharing(
    uint64_t addr, uint32_t thread_id, bool is_write, std::string_view file,
    uint32_t line) {
  uint64_t line_addr = get_line_address(addr);
  uint32_t byte_offset = addr & (line_size - 1);

  auto existing = line_accesses.find(line_addr);
  if (existing == line_accesses.end()) {
    if (line_accesses.size() >= max_tracked_lines)
      return;
    existing = line_accesses.emplace(line_addr, LineHistory{}).first;
  }

  auto &history = existing->second;
  history.record(thread_id, byte_offset, is_write, file, line);
  if (history.multiple_threads && history.multiple_offsets && history.has_write) {
    if (false_sharing_lines.insert(line_addr).second) {
      false_sharing_count++;
    }
  }
}

MultiCoreAccessResult MultiCoreCacheSystem::read(uint64_t address,
                                                 uint32_t thread_id,
                                                 std::string_view file,
                                                 uint32_t line) {
  int core = get_core_for_thread(thread_id);
  track_access_for_false_sharing(address, thread_id, false, file, line);

  // TLB lookup for data access
  dtlbs[core]->access(address);

  uint64_t line_addr = get_line_address(address);

  auto l1_info = l1_caches[core]->access(line_addr, false);
  if (l1_info.result == AccessResult::Hit) {
    // Check if this hit was due to a prefetch
    auto& pf_addrs = prefetched_addresses_per_core[core];
    if (pf_addrs.count(line_addr)) {
      prefetchers[core]->record_useful_prefetch();
      pf_addrs.erase(line_addr);
    }
    return {true, false, false, false};
  }

  // L1 miss - trigger prefetcher for this core
  issue_prefetches(core, line_addr);

  // Snoop other caches - may get data from Modified line
  auto snoop = coherence.request_read(core, line_addr);
  if (snoop.was_modified) {
    coherence_invalidations++;
    // Downgrade the owner's line from M to S
    l1_caches[snoop.data_source_core]->downgrade_to_shared(line_addr);
  }

  // Determine coherence state for new line:
  // Shared if others have it, Exclusive if we're the only one
  CoherenceState new_state =
      snoop.found ? CoherenceState::Shared : CoherenceState::Exclusive;

  auto l2_info = l2.access(line_addr, false);
  if (l2_info.result == AccessResult::Hit) {
    l1_caches[core]->install_with_state(line_addr, new_state);
    return {false, true, false, false};
  }

  // L2 miss - check L3 if it exists, otherwise go to memory
  bool l3_hit = false;
  if (has_l3()) {
    auto l3_info = l3_->access(line_addr, false);
    l3_hit = (l3_info.result == AccessResult::Hit);
  }
  l2.install(line_addr, false);
  l1_caches[core]->install_with_state(line_addr, new_state);

  return {false, false, l3_hit, !l3_hit};
}

MultiCoreAccessResult MultiCoreCacheSystem::write(uint64_t address,
                                                  uint32_t thread_id,
                                                  std::string_view file,
                                                  uint32_t line) {
  int core = get_core_for_thread(thread_id);
  track_access_for_false_sharing(address, thread_id, true, file, line);

  // TLB lookup for data access
  dtlbs[core]->access(address);

  uint64_t line_addr = get_line_address(address);

  // Request exclusive access - invalidates all other copies
  auto snoop = coherence.request_exclusive(core, line_addr);
  if (snoop.found) {
    coherence_invalidations++;
  }

  // Check if we have the line in L1
  auto l1_info = l1_caches[core]->access(line_addr, true);
  if (l1_info.result == AccessResult::Hit) {
    // Upgrade to Modified state (handles S->M, E->M transitions)
    l1_caches[core]->set_coherence_state(line_addr, CoherenceState::Modified);
    return {true, false, false, false};
  }

  // L1 miss - trigger prefetcher for this core
  issue_prefetches(core, line_addr);

  // Miss in L1 - need to fetch and install as Modified
  auto l2_info = l2.access(line_addr, false);
  if (l2_info.result == AccessResult::Hit) {
    l1_caches[core]->install_with_state(line_addr, CoherenceState::Modified);
    return {false, true, false, false};
  }

  // L2 miss - check L3 if it exists, otherwise go to memory
  bool l3_hit = false;
  if (has_l3()) {
    auto l3_info = l3_->access(line_addr, false);
    l3_hit = (l3_info.result == AccessResult::Hit);
  }
  l2.install(line_addr, false);
  l1_caches[core]->install_with_state(line_addr, CoherenceState::Modified);

  return {false, false, l3_hit, !l3_hit};
}

MultiCoreStats MultiCoreCacheSystem::get_stats() const {
  MultiCoreStats stats;
  for (const auto &l1 : l1_caches) {
    stats.l1_per_core.push_back(l1->get_stats());
  }
  for (const auto &pf : prefetchers) {
    stats.prefetch_per_core.push_back(pf->get_stats());
  }
  stats.l2 = l2.get_stats();
  stats.l3 = has_l3() ? l3_->get_stats() : CacheStats{};
  stats.coherence_invalidations = coherence_invalidations;
  stats.false_sharing_events = false_sharing_count;
  return stats;
}

TLBHierarchyStats MultiCoreCacheSystem::get_tlb_stats() const {
  TLBHierarchyStats stats;
  for (const auto &dtlb : dtlbs) {
    stats.dtlb += dtlb->get_stats();
  }
  // ITLB not tracked yet (would need instruction fetch tracking)
  return stats;
}

TLBStats MultiCoreCacheSystem::get_tlb_stats_for_core(int core) const {
  if (core < 0 || core >= num_cores)
    return TLBStats{};
  return dtlbs[core]->get_stats();
}

std::vector<FalseSharingReport>
MultiCoreCacheSystem::get_false_sharing_reports() const {
  std::vector<FalseSharingReport> reports;
  for (uint64_t line_addr : false_sharing_lines) {
    FalseSharingReport report;
    report.cache_line_addr = line_addr;

    auto it = line_accesses.find(line_addr);
    if (it != line_accesses.end()) {
      report.total_accesses = it->second.total_accesses;
      for (const auto &a : it->second.samples) {
        report.accesses.insert(report.accesses.end(), a.repeats,
            {line_addr, a.file, a.line, a.thread_id, a.is_write, a.byte_offset});
      }
    }
    reports.push_back(std::move(report));
  }
  return reports;
}

CoherenceState MultiCoreCacheSystem::get_l1_coherence_state(int core,
                                                            uint64_t address) const {
  if (core < 0 || core >= num_cores)
    return CoherenceState::Invalid;
  uint64_t line_addr = get_line_address(address);
  return l1_caches[core]->get_coherence_state(line_addr);
}

bool MultiCoreCacheSystem::is_line_in_l1(int core, uint64_t address) const {
  if (core < 0 || core >= num_cores)
    return false;
  uint64_t line_addr = get_line_address(address);
  return l1_caches[core]->is_present(line_addr);
}

const CacheLevel *MultiCoreCacheSystem::get_l1_cache(int core) const {
  if (core < 0 || core >= num_cores)
    return nullptr;
  return l1_caches[core].get();
}

PrefetchStats MultiCoreCacheSystem::get_prefetch_stats(int core) const {
  if (core < 0 || core >= num_cores)
    return PrefetchStats{};
  return prefetchers[core]->get_stats();
}

void MultiCoreCacheSystem::reset_prefetch_stats() {
  for (auto &pf : prefetchers) {
    pf->reset_stats();
  }
}

void MultiCoreCacheSystem::set_fast_mode(bool enable) {
  for (auto &l1 : l1_caches) {
    l1->set_track_3c_misses(!enable);
  }
  l2.set_track_3c_misses(!enable);
  if (has_l3()) {
    l3_->set_track_3c_misses(!enable);
  }
}
