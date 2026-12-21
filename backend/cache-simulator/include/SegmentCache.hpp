#pragma once

#include <algorithm>
#include <vector>
#include <list>
#include <unordered_map>
#include <optional>
#include <cstdint>
#include "TraceEvent.hpp"

namespace cache_explorer {

// Approximate replay preserves hit/miss counts, never cycle estimates.
struct SegmentCounts {
    uint64_t hits = 0, misses = 0;

    template<class Stats>
    void add_delta(const Stats &after, const Stats &before) {
        hits += after.hits - before.hits;
        misses += after.misses - before.misses;
    }
    template<class Stats>
    void apply(Stats &stats) const {
        stats.hits += hits;
        stats.misses += misses;
    }
};

struct CachedSegmentResult {
    SegmentCounts l1d, l1i, l2, l3, dtlb, itlb;
    uint64_t coherence_invalidations = 0;
    uint64_t modified_forwards = 0;
    uint64_t peer_fills = 0;

    size_t segment_length = 0;  // Number of events in segment
    uint64_t times_used = 0;

    template<class Stats>
    void apply_shared(Stats &stats) const {
        l2.apply(stats.l2);
        l3.apply(stats.l3);
    }
    template<class Stats>
    void apply_coherence(Stats &stats) const {
        stats.coherence_invalidations += coherence_invalidations;
        stats.modified_forwards += modified_forwards;
        stats.peer_fills += peer_fills;
    }
};

/**
 * Key for looking up cached segments
 */
struct SegmentCacheKey {
    uint64_t pattern_hash;      // Hash of access pattern (addresses + types)
    uint64_t cache_state_hash;  // Hash of cache state

    bool operator==(const SegmentCacheKey& other) const {
        return pattern_hash == other.pattern_hash &&
               cache_state_hash == other.cache_state_hash;
    }
};

} // namespace cache_explorer

// Hash function for SegmentCacheKey
namespace std {
    template<>
    struct hash<cache_explorer::SegmentCacheKey> {
        size_t operator()(const cache_explorer::SegmentCacheKey& key) const {
            return key.pattern_hash ^ (key.cache_state_hash << 1);
        }
    };
}

namespace cache_explorer {

// Approximate replay for repeated access patterns. Prior segments are a
// proxy for cache state, so this mode cannot support timing comparisons.
class SegmentCache {
public:
    /**
     * Constructor
     * @param segment_size Number of events to consider as one segment (10-50 typical)
     * @param max_cache_entries Maximum cached segments (LRU eviction beyond this)
     */
    explicit SegmentCache(size_t segment_size = 20, size_t max_cache_entries = 10000);

    // Accept both raw events and compact replay records without expanding a batch.
    template<class Events>
    std::optional<CachedSegmentResult> lookup(const Events &events, size_t start, uint64_t state) const {
        if (start > events.size() || segment_size_ > events.size() - start) return std::nullopt;
        return lookup({hash_pattern(events, start, segment_size_), state});
    }

    template<class Events>
    void store(const Events &events, size_t start, uint64_t state, const CachedSegmentResult &result) {
        if (max_cache_entries_ && start <= events.size() && segment_size_ <= events.size() - start)
            store({hash_pattern(events, start, segment_size_), state}, result);
    }

    template<class Events>
    static uint64_t hash_pattern(
        const Events& events,
        size_t start,
        size_t length) {

        // FNV-1a hash algorithm (fast, good distribution)
        const uint64_t FNV_OFFSET_BASIS = 14695981039346656037ULL;
        const uint64_t FNV_PRIME = 1099511628211ULL;

        uint64_t hash = FNV_OFFSET_BASIS;

        if (start >= events.size()) return hash;
        size_t end = start + std::min(length, events.size() - start);
        for (size_t i = start; i < end; i++) {
            const auto& event = events[i];

            // Hash event type flags
            uint64_t type_bits = 0;
            if (event.is_write) type_bits |= 1;
            if (event.is_icache) type_bits |= 2;
            if (event.is_vector) type_bits |= 4;
            if (event.is_atomic) type_bits |= 8;
            if (event.is_prefetch) type_bits |= 16;
            if (event.is_branch) type_bits |= 32;
            if (event.is_memcpy) type_bits |= 64;
            if (event.is_memmove) type_bits |= 128;
            if (event.is_memset) type_bits |= 256;
            if (event.is_rmw) type_bits |= 512;
            if (event.is_cmpxchg) type_bits |= 1024;
            if (event.is_prefetch) type_bits |= uint64_t(event.prefetch_hint) << 11;
            auto mix = [&](uint64_t field) { hash = (hash ^ field) * FNV_PRIME; };
            if (event.is_memcpy || event.is_memmove) mix(event.src_address);
            mix(type_bits);
            mix(event.address);
            mix(event.size);
            mix(event.thread_id);
        }
        return hash;
    }

    // Statistics
    uint64_t get_hits() const { return cache_hits_; }
    uint64_t get_misses() const { return cache_misses_; }
    double get_hit_rate() const {
        uint64_t total = cache_hits_ + cache_misses_;
        return total > 0 ? (double)cache_hits_ / total : 0.0;
    }
    size_t get_cache_size() const { return cache_.size(); }

    void clear() {
        cache_.clear();
        recency_.clear();
        cache_hits_ = cache_misses_ = 0;
    }

    SegmentCache(const SegmentCache &other);
    SegmentCache(SegmentCache &&) = default;
    SegmentCache &operator=(SegmentCache &&) = default;
    SegmentCache &operator=(const SegmentCache &other) {
        return *this = SegmentCache(other);
    }

private:
    std::optional<CachedSegmentResult> lookup(SegmentCacheKey key) const;
    void store(SegmentCacheKey key, const CachedSegmentResult &result);
    size_t segment_size_;           // Number of events per segment
    size_t max_cache_entries_;      // Max cached segments

    mutable uint64_t cache_hits_ = 0;
    mutable uint64_t cache_misses_ = 0;

    // The list owns the keys in most-recent-first order. A hit moves the
    // existing node without allocating or invalidating its iterator.
    struct Entry {
        CachedSegmentResult result;
        std::list<SegmentCacheKey>::iterator position;
    };
    mutable std::list<SegmentCacheKey> recency_;
    mutable std::unordered_map<SegmentCacheKey, Entry> cache_;
};

} // namespace cache_explorer
