#include "../include/CacheSystem.hpp"
#include <algorithm>

std::optional<bool> VictimCache::exchange(uint64_t base, const AccessInfo &displaced,
                                          std::vector<uint64_t> &writebacks) {
  if (!enabled()) return std::nullopt;
  auto it = std::find_if(lines.begin(), lines.end(), [base](const Line &v) { return v.address == base; });
  std::optional<bool> dirty;
  if (it != lines.end()) {
    ++hits_;
    dirty = it->dirty;
    lines.erase(it);
  } else ++misses_;
  if (displaced.had_eviction) {
    if (lines.size() == capacity) {
      if (lines.front().dirty) writebacks.push_back(lines.front().address);
      lines.erase(lines.begin());
    }
    lines.push_back({displaced.evicted_address, displaced.was_dirty});
  }
  return dirty;
}

bool CacheSystem::handle_inclusive_eviction(uint64_t evicted_addr, CacheLevel &from_level) {
  prefetched_addresses.erase(evicted_addr);
  bool dirty = l1d.invalidate(evicted_addr, true);
  if (has_l3() && &from_level == &*l3_)
    dirty |= l2.invalidate(evicted_addr, true);
  l1i.invalidate(evicted_addr);
  return dirty;
}

void CacheSystem::demote(AccessInfo displaced, std::vector<uint64_t> &writebacks) {
  if (!displaced.had_eviction) return;
  // Split L1 may retain another copy. Keep the lower levels exclusive,
  // and write out dirty data rather than assigning ownership to L1I.
  if (l1d.is_present(displaced.evicted_address) || l1i.is_present(displaced.evicted_address)) {
    if (displaced.was_dirty) writebacks.push_back(displaced.evicted_address);
    return;
  }
  auto lower = l2.install(displaced.evicted_address, displaced.was_dirty);
  if (lower.had_eviction && has_l3())
    lower = l3_->install(lower.evicted_address, lower.was_dirty);
  if (lower.was_dirty) writebacks.push_back(lower.evicted_address);
}

void CacheSystem::issue_prefetches(const std::vector<uint64_t> &addrs, std::vector<uint64_t> &writebacks) {
  for (uint64_t addr : addrs) {
    if (l1d.is_present(addr)) continue;
    auto install = [&](bool dirty) {
      const auto replaced = l1d.install(addr, dirty);
      if (replaced.had_eviction) prefetched_addresses.erase(replaced.evicted_address);
      return replaced;
    };
    if (inclusion_policy == InclusionPolicy::Exclusive) {
      auto dirty = l2.take(addr, false);
      if (!dirty && has_l3()) dirty = l3_->take(addr, false);
      demote(install(dirty.value_or(false)), writebacks);
    } else {
      auto replaced = install(false);
      if (replaced.was_dirty) writebacks.push_back(replaced.evicted_address);
      auto fill = [&](CacheLevel &level) {
        if (level.is_present(addr)) return;
        auto info = level.install(addr, false);
        const bool dirty = inclusion_policy == InclusionPolicy::Inclusive && info.had_eviction &&
            handle_inclusive_eviction(info.evicted_address, level);
        if (dirty || info.was_dirty) writebacks.push_back(info.evicted_address);
      };
      fill(l2);
      if (has_l3()) fill(*l3_);
    }
    prefetched_addresses.insert(addr);
  }
}

void CacheSystem::enable_prefetching(PrefetchPolicy policy, int degree) {
  prefetcher.set_policy(policy);
  prefetcher.set_degree(degree);
  prefetch_enabled = true;
}

void CacheSystem::disable_prefetching() {
  prefetch_enabled = false;
  prefetcher.set_policy(PrefetchPolicy::NONE);
}

SystemAccessResult CacheSystem::access_hierarchy(uint64_t address,
                                                  bool is_write,
                                                  CacheLevel &l1,
                                                  TLB &tlb,
                                                  uint64_t pc) {
  SystemAccessResult result = {false, false, false, false, false, false, {}, 0, 0};

  // TLB lookup (happens before/in parallel with cache access)
  bool tlb_miss = false;
  if (tlb_enabled) {
    bool tlb_hit = tlb.access(address);
    tlb_miss = !tlb_hit;
    if (&tlb == &dtlb) {
      result.dtlb_hit = tlb_hit;
    } else {
      result.itlb_hit = tlb_hit;
    }
  }

  auto charge = [&](int cost, uint64_t &bucket) {
    bucket += cost;
    result.cycles = cost;
    if (tlb_miss) {
      result.cycles += latency_config.tlb_miss_penalty;
      timing_stats.tlb_miss_cycles += latency_config.tlb_miss_penalty;
    }
    timing_stats.total_cycles += result.cycles;
  };
  const auto base = address & ~(uint64_t(l1.get_line_size()) - 1);
  const bool prefetch_data = prefetch_enabled && &l1 == &l1d;
  const auto l1_info = l1.access(address, is_write);
  if (l1_info.result == AccessResult::Hit) [[likely]] {
    result.l1_hit = true;
    charge(latency_config.l1_hit, timing_stats.l1_hit_cycles);
    if (prefetch_data && prefetched_addresses.erase(base)) prefetcher.record_useful_prefetch();
    return result;
  }
  if (prefetch_data && l1_info.had_eviction) prefetched_addresses.erase(l1_info.evicted_address);

  if (victims.enabled() && &l1 == &l1d) {
    if (auto dirty = victims.exchange(base, l1_info, result.writebacks)) {
      if (*dirty) l1.install(address, true);
      // Use the L2 service class for pipeline timing, without charging an L2 demand.
      result.victim_hit = true;
      charge(latency_config.l2_hit, timing_stats.l2_hit_cycles);
      return result;
    }
  }

  if (inclusion_policy == InclusionPolicy::Exclusive) {
    // Remove the requested line before demoting the L1 victim. Otherwise a
    // conflicting demotion can displace the line about to be promoted.
    const bool instruction = &l1 == &l1i;
    auto dirty = l2.take(address, true, instruction);
    result.l2_hit = dirty.has_value();
    if (!dirty && has_l3()) {
      dirty = l3_->take(address, true, instruction);
      result.l3_hit = dirty.has_value();
    }
    if (dirty.value_or(false)) {
      if (instruction) result.writebacks.push_back(base);
      else l1.install(address, true);
    }
    demote(l1_info, result.writebacks);
  } else {
    if (l1_info.was_dirty && !victims.enabled()) result.writebacks.push_back(l1_info.evicted_address);
    auto demand = [&](CacheLevel &level) {
      const auto info = level.access(address, is_write);
      const bool dirty = inclusion_policy == InclusionPolicy::Inclusive && info.had_eviction &&
          handle_inclusive_eviction(info.evicted_address, level);
      if (dirty || info.was_dirty) result.writebacks.push_back(info.evicted_address);
      return info.result == AccessResult::Hit;
    };
    result.l2_hit = demand(l2);
    result.l3_hit = !result.l2_hit && has_l3() && demand(*l3_);
  }

  result.memory_access = !result.l2_hit && !result.l3_hit;
  if (result.l2_hit) charge(latency_config.l2_hit, timing_stats.l2_hit_cycles);
  else if (result.l3_hit) charge(latency_config.l3_hit, timing_stats.l3_hit_cycles);
  else charge(latency_config.memory, timing_stats.memory_cycles);

  if (prefetch_data) {
    auto predicted = prefetcher.on_miss(address, pc);
    result.prefetches_issued = static_cast<int>(predicted.size());
    issue_prefetches(predicted, result.writebacks);
  }
  return result;
}

SystemAccessResult CacheSystem::read(uint64_t address, uint64_t pc) {
  return access_hierarchy(address, false, l1d, dtlb, pc);
}

SystemAccessResult CacheSystem::write(uint64_t address, uint64_t pc) {
  return access_hierarchy(address, true, l1d, dtlb, pc);
}

SystemAccessResult CacheSystem::fetch(uint64_t address, uint64_t pc) {
  return access_hierarchy(address, false, l1i, itlb, pc);
}

HierarchyStats CacheSystem::get_stats() const {
  CacheStats l3_stats = has_l3() ? l3_->get_stats() : CacheStats{};
  return {l1d.get_stats(), l1i.get_stats(), l2.get_stats(), l3_stats, timing_stats};
}

void CacheSystem::reset_stats() {
  l1d.reset_stats();
  l1i.reset_stats();
  l2.reset_stats();
  if (has_l3()) {
    l3_->reset_stats();
  }
  timing_stats.reset();
  victims.reset_stats();
}
