#include "../include/SegmentCache.hpp"
#include <iostream>
#include "../include/TraceBatch.hpp"
#include <cassert>
#include <vector>

using namespace cache_explorer;

void test_basic_caching() {
    SegmentCache cache(5, 100);  // 5 events per segment

    // Create a repetitive pattern (simulating a loop)
    std::vector<TraceEvent> events;
    for (int i = 0; i < 100; i++) {
        TraceEvent load{};
        load.is_write = false;
        load.address = 0x1000 + (i % 10) * 4;
        load.size = 4;
        load.file = "test.c";
        load.line = 10;
        load.thread_id = 0;
        events.push_back(load);

        TraceEvent store{};
        store.is_write = true;
        store.address = 0x2000 + (i % 10) * 4;
        store.size = 4;
        store.file = "test.c";
        store.line = 11;
        store.thread_id = 0;
        events.push_back(store);
    }

    // First lookup - should miss
    uint64_t cache_state_hash = 0x12345678;
    auto result1 = cache.lookup(events, 0, cache_state_hash);
    assert(!result1.has_value());
    assert(cache.get_misses() == 1);
    assert(cache.get_hits() == 0);

    // Store a result
    CachedSegmentResult stored;
    stored.l1d.hits = 3;
    stored.l1d.misses = 2;
    stored.segment_length = 5;
    cache.store(events, 0, cache_state_hash, stored);

    // Second lookup - should hit
    auto result2 = cache.lookup(events, 0, cache_state_hash);
    assert(result2.has_value());
    assert(result2->l1d.hits == 3);
    assert(result2->l1d.misses == 2);
    assert(cache.get_hits() == 1);

    // Different cache state - should miss
    uint64_t different_state = 0x87654321;
    auto result3 = cache.lookup(events, 0, different_state);
    assert(!result3.has_value());
    assert(cache.get_misses() == 2);

    std::cout << "✓ Basic caching test passed\n";
}

void test_pattern_hashing() {
    SegmentCache cache(3, 100);

    auto make_load = [](uint64_t addr) {
        TraceEvent e{};
        e.address = addr;
        e.size = 4;
        e.file = "test.c";
        e.line = 10;
        return e;
    };

    auto make_store = [](uint64_t addr) {
        TraceEvent e{};
        e.is_write = true;
        e.address = addr;
        e.size = 4;
        e.file = "test.c";
        e.line = 11;
        return e;
    };

    std::vector<TraceEvent> events1;
    events1.push_back(make_load(0x1000));
    events1.push_back(make_store(0x2000));
    events1.push_back(make_load(0x3000));

    std::vector<TraceEvent> events2;
    events2.push_back(make_load(0x1000));
    events2.push_back(make_store(0x2000));
    events2.push_back(make_load(0x3000));

    // Same pattern should have same hash
    uint64_t hash1 = SegmentCache::hash_pattern(events1, 0, 3);
    uint64_t hash2 = SegmentCache::hash_pattern(events2, 0, 3);
    assert(hash1 == hash2);

    // Different pattern should have different hash
    events2[2].address = 0x4000;  // Change address
    uint64_t hash3 = SegmentCache::hash_pattern(events2, 0, 3);
    assert(hash1 != hash3);
    events2 = events1;
    events2[1].is_memcpy = true;
    const auto copy = SegmentCache::hash_pattern(events2, 0, 3);
    assert(hash1 != copy);
    events2[1].src_address = 0x5000;
    assert(copy != SegmentCache::hash_pattern(events2, 0, 3));

    std::cout << "✓ Pattern hashing test passed\n";
}

void test_cache_statistics() {
    SegmentCache cache(5, 100);

    std::vector<TraceEvent> events;
    for (int i = 0; i < 20; i++) {
        TraceEvent e{};
        e.address = 0x1000 + i * 4;
        e.size = 4;
        e.file = "test.c";
        e.line = 10;
        events.push_back(e);
    }

    uint64_t state = 0x1234;

    // Initial stats
    assert(cache.get_hits() == 0);
    assert(cache.get_misses() == 0);
    assert(cache.get_hit_rate() == 0.0);
    assert(cache.get_cache_size() == 0);

    // Miss
    cache.lookup(events, 0, state);
    assert(cache.get_misses() == 1);
    assert(cache.get_hit_rate() == 0.0);

    // Store and hit
    CachedSegmentResult result{};
    result.l1d.hits = 5;
    cache.store(events, 0, state, result);
    assert(cache.get_cache_size() == 1);

    cache.lookup(events, 0, state);
    assert(cache.get_hits() == 1);
    assert(cache.get_misses() == 1);
    assert(cache.get_hit_rate() == 0.5);

    std::cout << "✓ Cache statistics test passed\n";
}

void test_lru_eviction() {
    SegmentCache cache(3, 2);  // Max 2 entries

    std::vector<TraceEvent> events;
    for (int i = 0; i < 15; i++) {
        TraceEvent e{};
        e.address = 0x1000 + i * 4;
        e.size = 4;
        e.file = "test.c";
        e.line = 10;
        events.push_back(e);
    }

    CachedSegmentResult result{};
    result.l1d.hits = 1;

    // Store 3 different segments (should trigger eviction)
    cache.store(events, 0, 0x1111, result);
    assert(cache.get_cache_size() == 1);

    cache.store(events, 3, 0x2222, result);
    assert(cache.get_cache_size() == 2);

    assert(cache.lookup(events, 0, 0x1111));
    SegmentCache copy = cache;
    cache.store(events, 6, 0x3333, result);
    assert(cache.lookup(events, 0, 0x1111));
    assert(!cache.lookup(events, 3, 0x2222));
    assert(copy.lookup(events, 3, 0x2222));
    copy.clear();
    assert(!copy.lookup(events, 0, 0x1111));
    assert(copy.get_cache_size() == 0);
    assert(cache.get_cache_size() == 2);  // Should evict LRU

    std::cout << "✓ LRU eviction test passed\n";
}

void test_compact_replay() {
    TraceBatch batch;
    std::vector<TraceEvent> events;
    for (size_t i = 0; i < 8200; ++i) {
        auto e = *parse_trace_event(i % 2 ? "B 0x123 1 a.c:1 T4" : "M 0x80 0x40 8 b.c:2 T7");
        if (e.is_branch && i % 3) e.branch_backward = (i % 3 == 1);
        if (i % 5 == 0) e.code_location = TraceCodeLocation{1, i};
        if (i >= 4094 && i <= 4098) {
            e.address |= (uint64_t(UINT32_MAX - i) << 32) | (uint64_t(i) << 16);
            if (e.is_branch) e.branch_id = e.address;
            e.line = UINT32_MAX - i;
        }
        if (i == 4094) e.size = UINT16_MAX;
        if (i == 4096) e.size = UINT32_MAX;
        if (i == 4098) e.size = 65536;
        e.file += std::to_string(i % 67);
        batch.append(e);
        events.push_back(e);
    }
    struct Recorder {
        std::vector<TraceEvent> rows;
        void process(const TraceEvent &e) { rows.push_back(e); }
    } replay;
    batch.replay(replay, 4084, events.size());
    assert(replay.rows.size() == events.size() - 4084);
    for (size_t i = 4084; i < events.size(); ++i) {
        const auto &e = replay.rows[i - 4084];
        const auto &original = events[i];
        assert(e.size == original.size && e.address == original.address);
        assert(e.file == original.file && e.line == original.line && e.thread_id == original.thread_id);
        assert(e.branch_backward == original.branch_backward && e.branch_id == original.branch_id);
        assert(e.code_location == original.code_location && e.src_address == original.src_address);
    }
    assert(SegmentCache::hash_pattern(batch, 4084, 32) == SegmentCache::hash_pattern(events, 4084, 32));
    Recorder full;
    batch.drain(full);
    assert(batch.empty() && full.rows.size() == events.size());
    for (size_t i = 0; i < events.size(); ++i) assert(full.rows[i].size == events[i].size);
    // A late odd address or flagged event promotes the packed prefix, even
    // when the last ordinary store has all its low address bits set.
    for (size_t i = 0; i < 8192; ++i) {
        TraceEvent event;
        event.address = i == 4095 ? 0xffff : 0xfffe;
        event.is_write = i % 2;
        event.is_atomic = i == 8191;
        event.size = 4;
        batch.append(event);
    }
    Recorder promoted;
    batch.replay(promoted, 0, batch.size());
    for (size_t i = 0; i < batch.size(); ++i) {
        const auto &event = promoted.rows[i];
        assert(event.address == (i == 4095 ? 0xffff : 0xfffe));
        assert(event.address == batch[i].address && event.is_write == i % 2);
        assert(event.is_atomic == (i == 8191));
    }
    batch.clear();
    batch.append(events.front());
    assert(batch.size() == 1);
}

int main() {
    test_compact_replay();
    std::cout << "Running SegmentCache tests...\n\n";

    test_basic_caching();
    test_pattern_hashing();
    test_cache_statistics();
    test_lru_eviction();

    std::cout << "\n✅ All SegmentCache tests passed!\n";
    return 0;
}
