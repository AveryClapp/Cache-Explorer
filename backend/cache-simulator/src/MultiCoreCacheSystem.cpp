#include "include/MultiCoreCacheSystem.hpp"
#include <iostream>
#include <utility>
#include <algorithm>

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

// A modified owner may outlive both shared copies. A demand or prefetch
// can restore them without a DRAM access or a fictitious shared-cache hit.
bool MultiCoreCacheSystem::restore_from_peer(uint64_t addr, bool exclusive) {
  if (l2.is_present(addr) || (has_l3() && l3_->is_present(addr))) return false;
  // A writer takes dirty ownership in L1. Only a read downgrades the
  // previous owner to Shared and leaves dirty data in the backing cache.
  if (has_l3()) l3_->install(addr, !exclusive);
  l2.install(addr, !exclusive);
  ++peer_fills;
  return true;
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
    const auto snoop = coherence.request_read(core, line_addr);
    if (snoop.was_modified) ++modified_forwards;

    // Install prefetched line as Shared (if others have it) or Exclusive
    CoherenceState pf_state =
        snoop.found ? CoherenceState::Shared : CoherenceState::Exclusive;

    // Fetch into L2/L3 if needed, then L1
    const bool peer_fill = snoop.was_modified && restore_from_peer(line_addr, false);
    if (!peer_fill && !l2.is_present(line_addr)) {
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
      if (!overflow) overflow = std::make_unique<std::unordered_map<uint32_t, FalseSharingEvent>>();
      // Count the access that falls out of the window, even if its thread
      // will no longer have a witness in the retained samples.
      const bool replace = other_thread || other_offset;
      auto &last = samples.back();
      const auto tid = replace ? last.thread_id : thread;
      auto [it, inserted] = overflow->try_emplace(tid);
      // Keep a write visible even when earlier reads occupied this slot.
      const auto count = inserted ? 1 : it->second.repeats + 1;
      if (inserted || (!it->second.is_write && (replace ? last.is_write : write))) {
        it->second = replace
            ? FalseSharingEvent(0, last.file, last.line, tid, last.is_write, last.byte_offset)
            : FalseSharingEvent(0, std::string(file), line, tid, write, offset);
      }
      it->second.repeats = count;
      if (!replace) return;
      if (--last.repeats == 0) samples.pop_back();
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

MultiCoreCacheSystem::LineHistory *MultiCoreCacheSystem::track_access_for_false_sharing(
    uint64_t addr, uint32_t thread_id, bool is_write, std::string_view file,
    uint32_t line) {
  uint64_t line_addr = get_line_address(addr);
  uint32_t byte_offset = addr & (line_size - 1);

  auto existing = line_accesses.find(line_addr);
  if (existing == line_accesses.end()) {
    // Pin confirmed reports. Give other contended lines one extra trip
    // through the FIFO, so only confirmed lines can exhaust the budget.
    if (line_accesses.size() >= max_tracked_lines) {
      false_sharing_limited = true;
      while (!history_order.empty()) {
        const auto oldest = history_order.front();
        history_order.pop_front();
        if (false_sharing_lines.count(oldest)) continue;
        auto victim = line_accesses.find(oldest);
        auto &row = victim->second;
        if (row.invalidating_writes && !row.deferred) {
          row.deferred = true;
          history_order.push_back(oldest);
          continue;
        }
        line_accesses.erase(victim);
        break;
      }
      if (line_accesses.size() >= max_tracked_lines) return nullptr;
    }
    history_order.push_back(line_addr);
    existing = line_accesses.try_emplace(line_addr).first;
  }

  auto &history = existing->second;
  history.record(thread_id, byte_offset, is_write, file, line);
  if (history.multiple_threads && history.multiple_offsets && history.has_write) {
    false_sharing_lines.insert(line_addr);
  }
  return &history;
}

std::vector<MultiCoreCacheSystem::Contention> MultiCoreCacheSystem::contention() const {
  std::vector<Contention> rows;
  for (const auto &[address, h] : line_accesses) {
    if (!h.invalidating_writes) continue;
    rows.push_back({address, h.invalidating_writes, h.total_accesses, h.invalidated_copies, {}, {}});
  }
  const auto limit = std::min<size_t>(12, rows.size());
  std::partial_sort(rows.begin(), rows.begin() + limit, rows.end(), [](const auto &a, const auto &b) {
    // Compare fractions exactly (both counts bounded by the trace limit).
    const auto left = a.copies * b.accesses, right = b.copies * a.accesses;
    if (left != right) return left > right;
    return a.writes == b.writes ? a.address < b.address : a.writes > b.writes;
  });
  rows.resize(limit);
  for (auto &row : rows) {
    row.by_core.resize(num_cores);
    const auto &h = line_accesses.at(row.address);
    row.invalidating_by_core.resize(num_cores);
    for (const auto &[core, n] : h.invalidations) row.invalidating_by_core[core] = n;
    h.for_each_sample([&](const auto &a) {
      auto it = thread_to_core.find(a.thread_id);
      row.by_core[it == thread_to_core.end() ? a.thread_id % num_cores : it->second] += a.repeats;
    });
  }
  return rows;
}

MultiCoreAccessResult MultiCoreCacheSystem::read(uint64_t address,
                                                 uint32_t thread_id,
                                                 std::string_view file,
                                                 uint32_t line) {
  return access(address, thread_id, Access::Read, file, line);
}

MultiCoreAccessResult MultiCoreCacheSystem::write(uint64_t address,
                                                  uint32_t thread_id,
                                                  std::string_view file,
                                                  uint32_t line) {
  return access(address, thread_id, Access::Write, file, line);
}

MultiCoreAccessResult MultiCoreCacheSystem::access(
    uint64_t address, uint32_t thread, Access kind, std::string_view file, uint32_t line) {
  const int core = get_core_for_thread(thread);
  const bool write = kind == Access::Write;
  // A prefetch can acquire a copy, but it has no demand byte offset.
  auto *history = kind == Access::Prefetch ? nullptr :
      track_access_for_false_sharing(address, thread, write, file, line);
  dtlbs[core]->access(address);

  const auto addr = get_line_address(address);
  auto &l1 = *l1_caches[core];
  // Writes invalidate peer copies even on a local hit. Reads snoop only on misses.
  auto snoop = write ? coherence.request_exclusive(core, addr) : SnoopResult{};
  if (snoop.found) {
    ++coherence_invalidations;
    if (history) {
      ++history->invalidating_writes;
      history->invalidated_copies += snoop.invalidated_copies;
      auto &counts = history->invalidations;
      auto found = std::find_if(counts.begin(), counts.end(), [core](auto &v) { return v.first == core; });
      if (found == counts.end()) counts.emplace_back(core, snoop.invalidated_copies);
      else found->second += snoop.invalidated_copies;
    }
  }
  if (l1.access(addr, write).result == AccessResult::Hit) {
    if (write) l1.set_coherence_state(addr, CoherenceState::Modified);
    else if (prefetched_addresses_per_core[core].erase(addr))
      prefetchers[core]->record_useful_prefetch();
    return {true, false, false, false};
  }

  auto state = CoherenceState::Modified;
  if (!write) {
    snoop = coherence.request_read(core, addr);
    if (snoop.was_modified) ++modified_forwards;
    state = snoop.found ? CoherenceState::Shared : CoherenceState::Exclusive;
  }

  // Resolve the demand before its own prefetches can evict shared copies.
  const bool peer = snoop.was_modified && restore_from_peer(addr, write);
  const bool l2_hit = !peer && l2.access(addr, false).result == AccessResult::Hit;
  const bool l3_hit = !peer && !l2_hit && has_l3() && l3_->access(addr, false).result == AccessResult::Hit;
  if (!peer && !l2_hit) l2.install(addr, false);
  l1.install_with_state(addr, state);
  issue_prefetches(core, addr);
  return {false, l2_hit, l3_hit, !peer && !l2_hit && !l3_hit, peer};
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
  stats.modified_forwards = modified_forwards;
  stats.peer_fills = peer_fills;
  stats.false_sharing_events = false_sharing_lines.size();
  stats.false_sharing_limited = false_sharing_limited;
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
MultiCoreCacheSystem::get_false_sharing_reports(bool compact) const {
  std::vector<FalseSharingReport> reports;
  for (uint64_t line_addr : false_sharing_lines) {
    FalseSharingReport report;
    report.cache_line_addr = line_addr;

    auto it = line_accesses.find(line_addr);
    if (it != line_accesses.end()) {
      report.total_accesses = it->second.total_accesses;
      report.invalidation_count = it->second.invalidating_writes;
      if (it->second.overflow) {
        for (const auto &entry : *it->second.overflow) {
          report.overflow.push_back(entry.second);
          report.overflow.back().cache_line_addr = line_addr;
        }
      }
      report.accesses.reserve(compact ? it->second.samples.size()
                                      : std::min<uint64_t>(report.total_accesses, max_samples_per_line));
      for (const auto &a : it->second.samples) {
        const int count = compact ? 1 : a.repeats;
        for (int i = 0; i < count; ++i)
          report.accesses.emplace_back(line_addr, a.file, a.line, a.thread_id, a.is_write,
                                       a.byte_offset, compact ? a.repeats : 1);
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
