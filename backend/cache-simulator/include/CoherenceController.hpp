#pragma once

#include <cstdint>
#include <deque>
#include <vector>

#include "CacheLevel.hpp"
#include "CoherenceState.hpp"

struct SnoopResult {
  bool found;
  bool was_modified;
  uint64_t data_source_core;
  unsigned invalidated_copies = 0;
};

struct CoherenceEvent {
  enum Type { BusRead, BusReadX, BusUpgrade, Invalidate, Writeback };
  Type type;
  uint64_t address;
  int source_core;
  int target_core = -1;
  uint64_t sequence = 0;
  CoherenceState peer_before = CoherenceState::Invalid;
};

class CoherenceController {
private:
  int num_cores;
  std::vector<CacheLevel *> l1_caches;

  SnoopResult snoop(int requester, uint64_t address, bool exclusive);
  std::deque<CoherenceEvent> history_;
  uint64_t observed_events_ = 0;
  void record(CoherenceEvent::Type type, uint64_t address, int source, int target,
              CoherenceState before = CoherenceState::Invalid) {
    if (history_.size() == 256) history_.pop_front();
    history_.push_back({type, address, source, target, ++observed_events_, before});
  }

public:
  explicit CoherenceController(int cores);

  void register_cache(int core_id, CacheLevel *cache);

  // Called when a core wants to read
  SnoopResult request_read(int requesting_core, uint64_t address);

  // Called when a core wants exclusive access (write)
  SnoopResult request_exclusive(int requesting_core, uint64_t address);

  // Shared residency only. Byte-level evidence lives in MultiCoreCacheSystem.
  [[nodiscard]] bool detect_false_sharing(uint64_t address, int line_size);

  void evict_line(int core_id, uint64_t address);

  [[nodiscard]] int get_sharer_count(uint64_t address) const;
  const std::deque<CoherenceEvent>& history() const { return history_; }
  uint64_t observed_events() const { return observed_events_; }
};
