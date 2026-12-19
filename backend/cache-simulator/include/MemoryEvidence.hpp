#pragma once
#include "CacheSystem.hpp"
#include "TraceEvent.hpp"
#include <algorithm>
#include "SourceRows.hpp"
#include <tuple>
#include <unordered_map>
#include <optional>

struct AccessEvidence {
    uint64_t address = 0, set = 0, tag = 0;
    int hit_level = 0;
    std::string miss_class;
    std::optional<int64_t> stride_bytes;
    std::optional<uint64_t> reuse_gap;
    std::optional<uint64_t> competing_address;
    std::string competing_file;
    uint32_t competing_line = 0;
    bool prefetched = false;
};
struct LineEvidence {
    std::string file;
    uint32_t line = 0;
    uint64_t accesses = 0, misses = 0, dram_fills = 0, tlb_misses = 0;
    uint64_t compulsory = 0, capacity = 0, conflict = 0, unclassified = 0;
    uint64_t previous_address = 0;
    AccessEvidence sample;
};

// Bounded explanatory observations, collected during simulation, never by
// replaying a second cache model. Reuse gap is temporal distance in demand
// accesses, NOT unique-line stack distance; set competitors are observations,
// not proof that one particular line caused an eviction.
class MemoryEvidence {
    CacheHierarchyConfig config_;
    SourceRows<LineEvidence> lines_;
    struct Previous { uint64_t address; std::string file; uint32_t line; };
    std::unordered_map<uint64_t, Previous> sets_;
    std::unordered_map<uint64_t, uint64_t> seen_;
public:
    uint64_t accesses = 0, dram_fills = 0, omitted_accesses = 0;
    explicit MemoryEvidence(const CacheHierarchyConfig& config) : config_(config) {}
    const CacheHierarchyConfig& config() const { return config_; }
    void reset() { lines_.clear(); sets_.clear(); seen_.clear(); accesses = dram_fills = omitted_accesses = 0; }
    void record(const TraceEvent& event, uint64_t address, const SystemAccessResult& result,
                const CacheStats& before, const CacheStats& after, bool prefetched) {
        ++accesses;
        if (result.memory_access) ++dram_fills;
        const auto set = config_.l1_data.get_index(address);
        // Only the first observation or latest miss is shown. Hits still
        // advance the global reuse and competition history for future misses.
        if (auto *row = lines_.get(event, 512)) {
            auto& line = *row;
            if (!result.l1_hit || !line.accesses) {
                auto& sample = line.sample;
                sample = {};
                sample.address = address;
                sample.set = set;
                sample.tag = config_.l1_data.get_tag(address);
                sample.hit_level = result.victim_hit ? 5 : result.l1_hit ? 1 : result.l2_hit ? 2 : result.l3_hit ? 3 : 4;
                sample.prefetched = prefetched;
                if (result.l1_hit) sample.miss_class = "hit";
                else if (after.compulsory_misses > before.compulsory_misses) {
                    ++line.compulsory;
                    sample.miss_class = "compulsory";
                } else if (after.capacity_misses > before.capacity_misses) {
                    ++line.capacity;
                    sample.miss_class = "capacity-heuristic";
                } else if (after.conflict_misses > before.conflict_misses) {
                    ++line.conflict;
                    sample.miss_class = "conflict-heuristic";
                } else {
                    ++line.unclassified;
                    sample.miss_class = "unclassified";
                }
                if (auto previous = seen_.find(address); previous != seen_.end())
                    sample.reuse_gap = accesses - previous->second - 1;
                if (auto it = sets_.find(set); it != sets_.end() && it->second.address != address) {
                    sample.competing_address = it->second.address;
                    sample.competing_file = it->second.file;
                    sample.competing_line = it->second.line;
                }
                if (line.accesses) {
                    const auto prev = line.previous_address;
                    const auto distance = address > prev ? address - prev : prev - address;
                    if (distance <= INT64_MAX) sample.stride_bytes = address >= prev ? int64_t(distance) : -int64_t(distance);
                }
            }
            line.previous_address = address;
            ++line.accesses;
            if (!result.dtlb_hit) ++line.tlb_misses;
            if (result.memory_access) ++line.dram_fills;
            if (!result.l1_hit) ++line.misses;
        } else ++omitted_accesses;

        if (seen_.size() >= 65536) seen_.clear();
        seen_[address] = accesses;
        if (sets_.size() < 65536 || sets_.count(set)) {
            auto& previous = sets_[set];
            previous.address = address;
            previous.file = event.file;
            previous.line = event.line;
        }
    }
    std::vector<LineEvidence> hottest(size_t limit = 24) const {
        std::vector<LineEvidence> rows;
        for (const auto& [_, row] : lines_) rows.push_back(row);
        std::sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) {
            if (a.misses != b.misses) return a.misses > b.misses;
            return std::tie(a.file, a.line) < std::tie(b.file, b.line);
        });
        if (rows.size() > limit) rows.resize(limit);
        return rows;
    }
};
