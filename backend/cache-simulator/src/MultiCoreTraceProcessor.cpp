#include "include/MultiCoreTraceProcessor.hpp"
#include "include/Ranking.hpp"

#include <algorithm>
#include <tuple>

MultiCoreTraceProcessor::MultiCoreTraceProcessor(int num_cores, const CacheConfig &l1_cfg,
                                                   const CacheConfig &l2_cfg,
                                                   const CacheConfig &l3_cfg,
                                                   PrefetchPolicy prefetch_policy,
                                                   int prefetch_degree)
    : cache(num_cores, l1_cfg, l2_cfg, l3_cfg, prefetch_policy, prefetch_degree) {}

void MultiCoreTraceProcessor::set_event_callback(std::function<void(const EventResult &)> cb) {
    event_callback = std::move(cb);
}

void MultiCoreTraceProcessor::process_line_access(const TraceEvent &event,
                                                  uint64_t line_addr,
                                                  uint64_t access_addr,
                                                  bool is_write) {
    const auto result = is_write
        ? cache.write(access_addr, event.thread_id, event.file, event.line)
        : cache.read(access_addr, event.thread_id, event.file, event.line);

    if (!event.file.empty()) {
        auto &stats = *source_stats.get(event);
        if (!stats.hits && !stats.misses) stats.first_thread = event.thread_id;
        else if (stats.first_thread != event.thread_id) {
            if (!stats.other_threads) stats.other_threads = std::make_unique<std::unordered_set<uint32_t>>();
            stats.other_threads->insert(event.thread_id);
        }
        ++(result.l1_hit ? stats.hits : stats.misses);
    }

    code_hotspots.record(event, is_write, result.l1_hit, result.l2_hit,
                         result.l3_hit, false, result.peer_fill);

    if (event_callback) {
        event_callback({result.l1_hit, result.l2_hit, result.l3_hit,
                        line_addr, event.size, event.file, event.line, is_write, access_addr, result.peer_fill});
    }
}

void MultiCoreTraceProcessor::process(const TraceEvent &event) {
    seen_threads.insert(event.thread_id);

    // The multicore hierarchy models data caches only.
    if (event.is_branch || event.is_icache) return;
    const auto line_size = cache.get_line_size();
    if (event.is_prefetch) {
        cache.read(accesses.prefetch(event.address, line_size), event.thread_id, event.file, event.line);
        return;
    }
    accesses.process(event, line_size, [&](const CacheLineAccess &line) {
        process_line_access(event, line.line_address, line.access_address, line.is_write);
    });
}

std::vector<MultiCoreSourceStats> MultiCoreTraceProcessor::get_hot_lines(size_t limit) const {
    auto best = ranking::top(source_stats, limit, ranking::by_misses);
    std::vector<MultiCoreSourceStats> sorted;
    sorted.reserve(best.size());
    for (auto *row : best) {
        sorted.push_back({std::string(row->file), row->line, row->hits, row->misses, {row->first_thread}});
        if (row->other_threads)
            sorted.back().threads.insert(row->other_threads->begin(), row->other_threads->end());
    }
    return sorted;
}

std::vector<CodeHotspot>
MultiCoreTraceProcessor::get_code_hotspots(size_t limit) const {
    return code_hotspots.hottest(limit);
}

std::vector<FalseSharingReport> MultiCoreTraceProcessor::get_false_sharing_reports() const {
    return cache.get_false_sharing_reports();
}
