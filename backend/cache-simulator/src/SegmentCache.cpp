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

std::optional<CachedSegmentResult> SegmentCache::lookup(SegmentCacheKey key) const {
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

void SegmentCache::store(SegmentCacheKey key, const CachedSegmentResult &result) {
    if (cache_.count(key)) return;
    if (cache_.size() == max_cache_entries_) {
        cache_.erase(recency_.back());
        recency_.pop_back();
    }
    recency_.push_front(key);
    cache_.emplace(key, Entry{result, recency_.begin()});
}

} // namespace cache_explorer
