#pragma once
#include "CacheSystem.hpp"
#include "TraceEvent.hpp"
#include "PipelineModel.hpp"
#include <algorithm>
#include <array>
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
    // Adjacent equal lines, sequential, reverse, repeated stride, other.
    std::array<uint64_t, 5> transitions{};
    std::array<uint64_t, 32> interval_misses{};
    int64_t last_stride = 0;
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
    struct Seen { uint64_t last = 0; uint8_t row = 0; };
    std::unordered_map<uint64_t, Seen> seen_;
public:
    // The first 16 distinct line bases remain fixed as windows merge in pairs.
    struct Window {
        uint64_t count = 0, misses = 0, fills = 0;
        std::array<uint64_t, 16> touches{};
        // One bit per level (L1D, L2, L3). Zero means absent from all three.
        std::array<uint8_t, 16> resident{};
        size_t probed = 0;
        uint64_t end_cycles = 0;
        void snapshot(const CacheSystem &cache, const std::vector<uint64_t> &lines, uint64_t cycles) {
            probed = lines.size();
            end_cycles = cycles;
            for (size_t i = 0; i < lines.size(); ++i) {
                const auto address = lines[i];
                resident[i] = (cache.get_l1d().probe(address) ? 1 : 0)
                    | (cache.get_l2().probe(address) ? 2 : 0)
                    | (cache.get_l3() && cache.get_l3()->probe(address) ? 4 : 0);
            }
        }
        void merge(const Window &other) {
            probed = other.probed;
            resident = other.resident;
            end_cycles = other.end_cycles;
            count += other.count; misses += other.misses; fills += other.fills;
            for (size_t i = 0; i < touches.size(); ++i) touches[i] += other.touches[i];
        }
    };
    std::array<Window, 32> windows{};
    std::vector<uint64_t> addresses;
    uint64_t width = 16;
    uint64_t accesses = 0, dram_fills = 0, store_fills = 0, omitted_accesses = 0;
    explicit MemoryEvidence(const CacheHierarchyConfig& config) : config_(config) {}
    const CacheHierarchyConfig& config() const { return config_; }
    void reset() { windows = {}; width = 16; addresses.clear(); lines_.clear(); sets_.clear(); seen_.clear(); accesses = dram_fills = store_fills = omitted_accesses = 0; }
    void snapshot_if_full(const CacheSystem &cache, const PipelineModel &pipeline) {
        if (accesses && (accesses & (width - 1)) == 0)
            windows[accesses / width - 1].snapshot(cache, addresses, pipeline.finish().total_cycles());
    }
    void record(const TraceEvent& event, uint64_t address, const SystemAccessResult& result,
                const CacheStats& before, const CacheStats& after, bool prefetched, bool is_write) {
        if (accesses == windows.size() * width) {
            for (size_t i = 0; i < windows.size() / 2; ++i) {
                windows[i] = windows[2*i];
                windows[i].merge(windows[2*i + 1]);
            }
            std::fill(windows.begin() + windows.size()/2, windows.end(), Window{});
            for (auto &[key, line] : lines_) {
                auto &counts = line.interval_misses;
                for (size_t i = 0; i < counts.size()/2; ++i)
                    counts[i] = counts[2*i] + counts[2*i + 1];
                std::fill(counts.begin() + counts.size()/2, counts.end(), 0);
            }
            width *= 2;
        }
        const auto interval = accesses / width;
        auto &window = windows[interval];
        ++window.count;
        window.misses += !result.l1_hit;
        window.fills += result.memory_access;
        // Reuse the history lookup instead of scanning the row list on every access.
        auto &seen = seen_[address];
        if (!seen.last) {
            const auto slot = std::find(addresses.begin(), addresses.end(), address);
            seen.row = static_cast<uint8_t>(slot - addresses.begin());
            if (slot == addresses.end() && addresses.size() < window.touches.size())
                addresses.push_back(address);
        }
        if (seen.row < window.touches.size()) ++window.touches[seen.row];
        ++accesses;
        if (result.memory_access) { ++dram_fills; store_fills += is_write; }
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
                if (seen.last) sample.reuse_gap = accesses - seen.last - 1;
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
            if (line.accesses) {
                // Normalized line bases lie within the supported trace address range.
                const auto previous = line.previous_address;
                const auto distance = address > previous ? address - previous : previous - address;
                const int64_t stride = distance > INT64_MAX ? 0 :
                    (address >= previous ? int64_t(distance) : -int64_t(distance));
                const int64_t size = config_.l1_data.line_size;
                const auto kind = distance > INT64_MAX ? 4 : stride == 0 ? 0 :
                    stride == size ? 1 : stride == -size ? 2 : stride == line.last_stride ? 3 : 4;
                ++line.transitions[kind];
                line.last_stride = stride;
            }
            line.previous_address = address;
            ++line.accesses;
            if (!result.dtlb_hit) ++line.tlb_misses;
            if (result.memory_access) ++line.dram_fills;
            if (!result.l1_hit) {
                ++line.misses;
                ++line.interval_misses[interval];
            }
        } else ++omitted_accesses;

        seen.last = accesses;
        if (seen_.size() >= 65536) {
            auto current = seen;
            seen_.clear();
            seen_.emplace(address, current);
        }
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
