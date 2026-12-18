#include "../include/SegmentCache.hpp"
#include <algorithm>

namespace cache_explorer {

SegmentCache::SegmentCache(size_t segment_size, size_t max_cache_entries)
    : segment_size_(segment_size), max_cache_entries_(max_cache_entries) {
    cache_.reserve(max_cache_entries);
}

SegmentCache::SegmentCache(const SegmentCache &other)
    : segment_size_(other.segment_size_), max_cache_entries_(other.max_cache_entries_),
      cache_hits_(other.cache_hits_), cache_misses_(other.cache_misses_),
      recency_(other.recency_) {
    for (auto it = recency_.begin(); it != recency_.end(); ++it)
        cache_.emplace(*it, Entry{other.cache_.at(*it).result, it});
}

std::optional<CachedSegmentResult> SegmentCache::lookup(
    const std::vector<TraceEvent>& events,
    size_t start_index,
    uint64_t cache_state_hash) const {

    // Not enough events left for a full segment
    if (start_index > events.size() || segment_size_ > events.size() - start_index) {
        return std::nullopt;
    }

    // Compute pattern hash
    uint64_t pattern_hash = hash_pattern(events, start_index, segment_size_);

    // Look up in cache
    SegmentCacheKey key{pattern_hash, cache_state_hash};
    auto it = cache_.find(key);

    if (it != cache_.end()) {
        cache_hits_++;
        recency_.splice(recency_.begin(), recency_, it->second.position);
        ++it->second.result.times_used;
        return it->second.result;
    }

    cache_misses_++;
    return std::nullopt;
}

void SegmentCache::store(
    const std::vector<TraceEvent>& events,
    size_t start_index,
    uint64_t cache_state_hash,
    const CachedSegmentResult& result) {

    if (!max_cache_entries_ || start_index > events.size() || segment_size_ > events.size() - start_index)
        return;

    const SegmentCacheKey key{hash_pattern(events, start_index, segment_size_), cache_state_hash};
    if (cache_.count(key)) return;
    if (cache_.size() == max_cache_entries_) {
        cache_.erase(recency_.back());
        recency_.pop_back();
    }
    recency_.push_front(key);
    cache_.emplace(key, Entry{result, recency_.begin()});
}

uint64_t SegmentCache::hash_pattern(
    const std::vector<TraceEvent>& events,
    size_t start,
    size_t length) {

    // FNV-1a hash algorithm (fast, good distribution)
    const uint64_t FNV_OFFSET_BASIS = 14695981039346656037ULL;
    const uint64_t FNV_PRIME = 1099511628211ULL;

    uint64_t hash = FNV_OFFSET_BASIS;

    size_t end = std::min(start + length, events.size());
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
        if (event.is_memcpy || event.is_memmove) {
            hash ^= event.src_address;
            hash *= FNV_PRIME;
        }
        hash ^= type_bits;
        hash *= FNV_PRIME;

        // Hash address (most important for pattern matching)
        hash ^= event.address;
        hash *= FNV_PRIME;

        // Hash size
        hash ^= event.size;
        hash *= FNV_PRIME;

        // Hash thread ID (multi-threading affects pattern)
        hash ^= event.thread_id;
        hash *= FNV_PRIME;

        // Source labels are independent of the simulated memory access.
    }
    return hash;
}

} // namespace cache_explorer
