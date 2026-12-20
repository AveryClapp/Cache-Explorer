#include "include/CoherenceController.hpp"
#include <algorithm>

CoherenceController::CoherenceController(int cores) : num_cores(cores) {
  l1_caches.resize(cores, nullptr);
}

void CoherenceController::register_cache(int core_id, CacheLevel *cache) {
  if (core_id >= 0 && core_id < num_cores)
    l1_caches[core_id] = cache;
}

// L1 residency is authoritative. An address directory would retain evicted
// entries and count the same sharer repeatedly during read/write transitions.
SnoopResult CoherenceController::snoop(int requester, uint64_t address, bool exclusive) {
  SnoopResult result{};
  for (int core = 0; core < num_cores; ++core) {
    auto *cache = l1_caches[core];
    if (core == requester || !cache) continue;
    bool dirty = false;
    if (exclusive) {
      if (!cache->is_present(address)) continue;
      dirty = cache->is_dirty(address);
      record(CoherenceEvent::Invalidate, address, requester, core);
      cache->invalidate(address);
      ++result.invalidated_copies;
    } else {
      if (!cache->get_line_for_writeback(address, dirty)) continue;
      cache->downgrade_to_shared(address);
      record(CoherenceEvent::BusRead, address, requester, core);
      if (dirty) record(CoherenceEvent::Writeback, address, core, requester);
    }
    result.found = true;
    if (dirty) {
      result.was_modified = true;
      result.data_source_core = core;
    }
  }
  return result;
}

SnoopResult CoherenceController::request_read(int core, uint64_t address) {
  return snoop(core, address, false);
}

SnoopResult CoherenceController::request_exclusive(int core, uint64_t address) {
  return snoop(core, address, true);
}

int CoherenceController::get_sharer_count(uint64_t address) const {
  return std::count_if(l1_caches.begin(), l1_caches.end(), [address](const auto *cache) {
    return cache && cache->is_present(address);
  });
}

bool CoherenceController::detect_false_sharing(uint64_t address, int line_size) {
  return get_sharer_count(address & ~(uint64_t(line_size) - 1)) > 1;
}

void CoherenceController::evict_line(int core, uint64_t address) {
  if (core >= 0 && core < num_cores && l1_caches[core] && l1_caches[core]->evict(address))
    record(CoherenceEvent::Writeback, address, core, -1);
}
