#pragma once

#include <cstdlib>
#include <optional>
#include <stdexcept>
#include <unordered_map>
#include <vector>

#include "../profiles/CacheConfig.hpp"
#include "CacheLine.hpp"
#include "CacheStats.hpp"
#include "EvictionPolicy.hpp"

enum class AccessResult { Hit, Miss, MissWithEviction };

struct AccessInfo {
  AccessResult result;
  bool was_dirty;
  uint64_t evicted_address;
  bool had_eviction;  // True if a valid line was evicted (for inclusive cache back-invalidation)
};

class CacheLevel {
private:
  CacheConfig config;
  // Untouched sets have no resident lines. Materialize ways on the first
  // fill or when a caller explicitly requests a complete visualization.
  mutable std::vector<std::vector<CacheLine>> sets;
  std::vector<bool> plru_bits;
  std::vector<int> set_mru_;  // MRU way index per set, -1 if none
  uint64_t access_time = 0;
  CacheStats stats;

  // Cached bit widths for performance (avoid repeated log2 calculations)
  int cached_offset_bits_;
  uint64_t index_mask_;
  int cached_tag_shift_;  // offset_bits + index_bits

  // For 3C miss classification (can be disabled for performance)
  bool track_3c_misses_ = true;
  std::unordered_map<uint64_t, uint64_t> ever_accessed;  // 64 line numbers per bitmap
  uint64_t unique_lines_accessed = 0;          // For capacity estimation

  uint64_t index_of(uint64_t address) const { return (address >> cached_offset_bits_) & index_mask_; }
  template<class Set>
  static auto find_line(Set &set, uint64_t tag) -> decltype(set.data()) {
    for (auto &line : set)
      if (line.valid && line.tag == tag) return &line;
    return nullptr;
  }
  CacheLine *lookup(uint64_t address) {
    return find_line(sets[index_of(address)], address >> cached_tag_shift_);
  }
  const CacheLine *lookup(uint64_t address) const {
    return find_line(sets[index_of(address)], address >> cached_tag_shift_);
  }
  int find_victim(uint64_t index);
  void classify_miss(uint64_t address);
  AccessInfo update(uint64_t address, bool dirty, bool demand,
                    std::optional<CoherenceState> state = std::nullopt);

  void update_replacement_state(uint64_t set_index, int way);
  uint64_t rebuild_address(uint64_t tag, uint64_t index) const;

public:
  CacheLevel() = delete;

  explicit CacheLevel(const CacheConfig &cfg);

  [[nodiscard]] const CacheConfig &get_config() const { return config; }
  [[nodiscard]] const CacheStats &get_stats() const { return stats; }
  void reset_stats() {
    stats.reset();
    ever_accessed.clear();
    unique_lines_accessed = 0;
    std::fill(set_mru_.begin(), set_mru_.end(), -1);
  }

  [[nodiscard]] int get_num_sets() const { return config.num_sets(); }
  [[nodiscard]] int get_associativity() const { return config.associativity; }
  [[nodiscard]] int get_size_kb() const { return config.kb_size; }
  [[nodiscard]] int get_line_size() const { return config.line_size; }
  [[nodiscard]] EvictionPolicy get_eviction_policy() const { return config.policy; }

  // Performance: disable 3C miss classification for faster simulation
  void set_track_3c_misses(bool enable) { track_3c_misses_ = enable; }
  [[nodiscard]] bool is_tracking_3c_misses() const { return track_3c_misses_; }

  AccessInfo access(uint64_t address, bool is_write);
  // Exclusive lower levels promote on hit and never allocate on demand misses.
  std::optional<bool> take(uint64_t address, bool demand, bool read_only = false);
  AccessInfo install(uint64_t address, bool is_dirty = false);
  AccessInfo install_with_state(uint64_t address, CoherenceState state);
  bool is_present(uint64_t address) const;
  bool invalidate(uint64_t address, bool write_back = false);
  bool evict(uint64_t address);  // Returns whether a writeback was required.
  bool is_dirty(uint64_t address) const;
  // Return the peer's state before serving a snoop, with one tag lookup.
  struct PeerCopy { CoherenceState state; bool dirty; };
  std::optional<PeerCopy> snoop(uint64_t address, bool exclusive);
  bool get_line_for_writeback(uint64_t address, bool &was_dirty);
  std::vector<uint64_t> get_all_addresses() const;
  [[nodiscard]] int way(uint64_t address, bool *dirty = nullptr) const {
    const auto *line = lookup(address);
    if (dirty) *dirty = line && line->dirty;
    return line ? static_cast<int>(line - sets[index_of(address)].data()) : -1;
  }

  // Get full cache state for visualization
  [[nodiscard]] const std::vector<std::vector<CacheLine>>& get_sets(bool materialize = true) const {
    if (materialize) for (auto &set : sets)
      if (set.empty()) set.resize(config.associativity);
    return sets;
  }

  // MESI coherence state management
  [[nodiscard]] CoherenceState get_coherence_state(uint64_t address) const;
  void set_coherence_state(uint64_t address, CoherenceState state);
  bool upgrade_to_modified(uint64_t address);  // Returns true if upgrade was needed
  void downgrade_to_shared(uint64_t address);
};
