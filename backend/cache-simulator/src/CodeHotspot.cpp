#include "include/CodeHotspot.hpp"
#include "include/Ranking.hpp"

#include <algorithm>
#include <functional>

size_t CodeHotspotTracker::LocationHash::operator()(
    const TraceCodeLocation &location) const {
  size_t hash = std::hash<uint32_t>{}(location.image_table_id);
  hash ^= std::hash<uint64_t>{}(location.rva) + 0x9e3779b9 + (hash << 6) +
          (hash >> 2);
  return hash;
}

void CodeHotspotTracker::record_location(const TraceCodeLocation &location, bool is_write,
                                         bool l1_hit, bool l2_hit, bool l3_hit, bool victim_hit, bool peer_fill) {
  auto [entry, inserted] = hotspots_.try_emplace(location);
  CodeHotspot &hotspot = entry->second;
  if (inserted) hotspot.location = location;
  ++hotspot.accesses;
  ++(is_write ? hotspot.writes : hotspot.reads);

  if (l1_hit) {
    ++hotspot.l1d_hits;
  } else {
    ++hotspot.l1d_misses;
    if (peer_fill)
      ++hotspot.peer_fills;
    else if (victim_hit)
      ++hotspot.victim_hits;
    else if (l2_hit)
      ++hotspot.l2_hits;
    else if (l3_hit)
      ++hotspot.l3_hits;
    else
      ++hotspot.memory_accesses;
  }
}

std::vector<CodeHotspot> CodeHotspotTracker::hottest(size_t limit) const {
  return ranking::copy(ranking::top(hotspots_, limit, [](const auto &left, const auto &right) {
    if (left.l1d_misses != right.l1d_misses)
      return left.l1d_misses > right.l1d_misses;
    if (left.accesses != right.accesses)
      return left.accesses > right.accesses;
    if (left.location.image_table_id != right.location.image_table_id)
      return left.location.image_table_id < right.location.image_table_id;
    return left.location.rva < right.location.rva;
  }));
}

void CodeHotspotTracker::reset() { hotspots_.clear(); }
