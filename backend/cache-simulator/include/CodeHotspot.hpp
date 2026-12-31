#pragma once

#include "TraceEvent.hpp"

#include <cstddef>
#include <cstdint>
#include <unordered_map>
#include <vector>

struct CodeHotspot {
  TraceCodeLocation location;
  uint64_t accesses = 0;
  uint64_t reads = 0;
  uint64_t writes = 0;
  uint64_t l1d_hits = 0;
  uint64_t l1d_misses = 0;
  uint64_t victim_hits = 0;
  uint64_t l2_hits = 0;
  uint64_t l3_hits = 0;
  uint64_t peer_fills = 0;
  uint64_t memory_accesses = 0;

  [[nodiscard]] double l1d_miss_rate() const {
    return accesses ? static_cast<double>(l1d_misses) / accesses : 0.0;
  }
};

class CodeHotspotTracker {
public:
  void record(const TraceEvent &event, bool is_write, bool l1_hit,
              bool l2_hit, bool l3_hit, bool victim_hit = false, bool peer_fill = false) {
    if (event.code_location && !event.is_icache && !event.is_prefetch && !event.is_branch)
      record_location(*event.code_location, is_write, l1_hit, l2_hit, l3_hit, victim_hit, peer_fill);
  }
  [[nodiscard]] std::vector<CodeHotspot>
  hottest(size_t limit = 100) const;
  void reset();

private:
  void record_location(const TraceCodeLocation &, bool is_write, bool l1_hit, bool l2_hit,
                       bool l3_hit, bool victim_hit, bool peer_fill);

  struct LocationHash {
    size_t operator()(const TraceCodeLocation &location) const;
  };

  std::unordered_map<TraceCodeLocation, CodeHotspot, LocationHash> hotspots_;
};
