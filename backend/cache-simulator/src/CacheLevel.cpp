#include "../include/CacheLevel.hpp"

CacheLevel::CacheLevel(const CacheConfig &cfg)
    : config(cfg) {
  if (!config.is_valid()) throw std::invalid_argument("Invalid cache configuration");
  cached_offset_bits_ = config.offset_bits();
  cached_tag_shift_ = cached_offset_bits_ + config.index_bits();
  const int count = config.num_sets();
  index_mask_ = count - 1;
  sets.resize(count);
  if (config.policy == EvictionPolicy::PLRU) plru_bits.resize(size_t(count) * config.associativity);
  set_mru_.resize(count, -1);
}

int CacheLevel::find_victim(uint64_t index) {
  auto &set = sets[index];
  const int ways = config.associativity;
  for (int way = 0; way < ways; ++way)
    if (!set[way].valid) return way;

  switch (config.policy) {
    case EvictionPolicy::RANDOM:
      return std::rand() % ways;
    case EvictionPolicy::PLRU: {
      const auto base = index * ways;
      int node = 0, way = 0;
      for (int stride = ways / 2; stride; stride /= 2) {
        const bool right = plru_bits[base + node];
        if (right) way += stride;
        node = 2 * node + 1 + right;
      }
      return way;
    }
    // SRRIP and BRRIP differ only on insertion.
    case EvictionPolicy::SRRIP:
    case EvictionPolicy::BRRIP:
      while (true) {
        for (int way = 0; way < ways; ++way)
          if (set[way].rrip_value >= 3) return way;
        for (auto &line : set) ++line.rrip_value;
      }
    default:
      int oldest = 0;
      for (int way = 1; way < ways; ++way)
        if (set[way].lru_time < set[oldest].lru_time) oldest = way;
      return oldest;
  }
}

void CacheLevel::update_replacement_state(uint64_t set_index, int way) {
  if (config.policy != EvictionPolicy::PLRU)
    return;

  // One bit per internal node. Wide sets can require more than one word.
  const auto base = set_index * config.associativity;
  int node = 0;
  for (int stride = config.associativity / 2; stride; stride /= 2) {
    const bool right = way >= stride;
    plru_bits[base + node] = !right;
    if (right) way -= stride;
    node = 2 * node + 1 + right;
  }
}

uint64_t CacheLevel::rebuild_address(uint64_t tag, uint64_t index) const {
  return (tag << cached_tag_shift_) | (index << cached_offset_bits_);
}

void CacheLevel::classify_miss(uint64_t address) {
  if (!track_3c_misses_) return;
  const uint64_t line = address >> cached_offset_bits_;
  const uint64_t mask = uint64_t{1} << (line & 63);
  auto &seen = ever_accessed[line >> 6];
  if (!(seen & mask)) {
    seen |= mask;
    ++unique_lines_accessed;
    ++stats.compulsory_misses;
  } else if (unique_lines_accessed > sets.size() * config.associativity) {
    ++stats.capacity_misses;
  } else {
    ++stats.conflict_misses;
  }
}

std::optional<bool> CacheLevel::take(uint64_t address, bool demand, bool read_only) {
  if (auto *line = lookup(address)) {
    if (demand) ++stats.hits;
    const bool dirty = line->dirty;
    if (dirty && read_only) ++stats.writebacks;
    line->reset();
    return dirty;
  }
  if (demand) {
    ++stats.misses;
    classify_miss(address);
  }
  return std::nullopt;
}

AccessInfo CacheLevel::access(uint64_t address, bool is_write) {
  return update(address, is_write, true);
}

AccessInfo CacheLevel::install(uint64_t address, bool dirty) {
  return update(address, dirty, false);
}

AccessInfo CacheLevel::install_with_state(uint64_t address, CoherenceState state) {
  return update(address, state == CoherenceState::Modified, false, state);
}

// Only demand accesses affect hit and miss counters. Fills share replacement
// and writeback accounting, and an explicit MESI state overrides dirty status.
AccessInfo CacheLevel::update(uint64_t address, bool dirty, bool demand,
                              std::optional<CoherenceState> state) {
  const auto tag = address >> cached_tag_shift_;
  const auto index = index_of(address);
  auto &set = sets[index];
  if (set.empty()) set.resize(config.associativity);
  int way = set_mru_[index];
  if (way < 0 || !set[way].valid || set[way].tag != tag) {
    const auto *match = find_line(set, tag);
    way = match ? static_cast<int>(match - set.data()) : -1;
  }

  AccessInfo result{AccessResult::Hit, false, 0, false};
  if (way >= 0) {
    if (demand) ++stats.hits;
    if (!state) dirty |= set[way].dirty;
    if (config.policy == EvictionPolicy::SRRIP || config.policy == EvictionPolicy::BRRIP)
      set[way].rrip_value = 0;
  } else {
    if (demand) {
      ++stats.misses;
      classify_miss(address);
    }
    way = find_victim(index);
    auto &victim = set[way];
    const bool writeback = victim.valid && victim.dirty;
    if (writeback) ++stats.writebacks;
    result = {writeback ? AccessResult::MissWithEviction : AccessResult::Miss,
              writeback, victim.valid ? rebuild_address(victim.tag, index) : 0, victim.valid};
    victim.valid = true;
    victim.tag = tag;
    if (config.policy == EvictionPolicy::SRRIP) victim.rrip_value = 2;
    if (config.policy == EvictionPolicy::BRRIP) victim.rrip_value = std::rand() % 32 == 0 ? 2 : 3;
  }

  auto &line = set[way];
  line.lru_time = ++access_time;
  line.dirty = dirty;
  if (state) line.coherence_state = *state;
  update_replacement_state(index, way);
  set_mru_[index] = way;
  return result;
}

bool CacheLevel::is_present(uint64_t address) const { return lookup(address) != nullptr; }

bool CacheLevel::invalidate(uint64_t address, bool write_back) {
  auto *line = lookup(address);
  if (!line) return false;
  ++stats.invalidations;
  const bool dirty = line->dirty;
  if (write_back && dirty) ++stats.writebacks;
  line->reset();
  return dirty;
}

bool CacheLevel::evict(uint64_t address) {
  auto *line = lookup(address);
  if (!line) return false;
  const bool dirty = line->dirty;
  if (dirty) ++stats.writebacks;
  line->reset();
  return dirty;
}

bool CacheLevel::is_dirty(uint64_t address) const {
  const auto *line = lookup(address);
  return line && line->dirty;
}

std::optional<CacheLevel::PeerCopy> CacheLevel::snoop(uint64_t address, bool exclusive) {
  auto *line = lookup(address);
  if (!line) return std::nullopt;
  const PeerCopy previous{line->coherence_state, line->dirty};
  if (exclusive) {
    ++stats.invalidations;
    line->reset();
  } else {
    line->coherence_state = CoherenceState::Shared;
    line->dirty = false;
  }
  return previous;
}

bool CacheLevel::get_line_for_writeback(uint64_t address, bool &was_dirty) {
  auto *line = lookup(address);
  was_dirty = line && line->dirty;
  if (line) line->dirty = false;
  return line != nullptr;
}

std::vector<uint64_t> CacheLevel::get_all_addresses() const {
  std::vector<uint64_t> addresses;
  for (size_t index = 0; index < sets.size(); ++index)
    for (const auto &line : sets[index])
      if (line.valid) addresses.push_back(rebuild_address(line.tag, index));
  return addresses;
}

CoherenceState CacheLevel::get_coherence_state(uint64_t address) const {
  const auto *line = lookup(address);
  return line ? line->coherence_state : CoherenceState::Invalid;
}

void CacheLevel::set_coherence_state(uint64_t address, CoherenceState state) {
  if (auto *line = lookup(address)) {
    line->coherence_state = state;
    if (state != CoherenceState::Exclusive) line->dirty = state == CoherenceState::Modified;
  }
}

bool CacheLevel::upgrade_to_modified(uint64_t address) {
  auto *line = lookup(address);
  if (!line || line->coherence_state == CoherenceState::Modified) return false;
  line->coherence_state = CoherenceState::Modified;
  line->dirty = true;
  return true;
}

void CacheLevel::downgrade_to_shared(uint64_t address) {
  set_coherence_state(address, CoherenceState::Shared);
}
