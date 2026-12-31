#pragma once
#include "CacheSystem.hpp"
#include "TraceEvent.hpp"
#include "PipelineModel.hpp"
#include <algorithm>
#include <array>
#include "SourceRows.hpp"
#include "Ranking.hpp"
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
// One series tracks successive line bases at a site or across all
// demands of an optimized function, in dynamic execution order.
struct DemandSeries {
    uint64_t accesses = 0, misses = 0, dram_fills = 0, previous_address = 0;
    int64_t last_stride = 0;
    std::array<uint64_t, 5> transitions{};

    std::optional<int64_t> observe(uint64_t address, int64_t size, const SystemAccessResult &result,
                                   std::vector<uint8_t> *recent = nullptr) {
        std::optional<int64_t> delta;
        if (accesses) {
            const auto distance = address > previous_address ? address - previous_address : previous_address - address;
            if (distance <= INT64_MAX)
                delta = address >= previous_address ? int64_t(distance) : -int64_t(distance);
            const uint8_t kind = !delta ? 4 : *delta == 0 ? 0 : *delta == size ? 1 :
                *delta == -size ? 2 : *delta == last_stride ? 3 : 4;
            ++transitions[kind];
            last_stride = delta.value_or(0);
            if (recent) {
                if (recent->size() < 999) recent->push_back(kind);
                else (*recent)[(accesses - 1) % 999] = kind;
            }
        }
        previous_address = address;
        ++accesses;
        misses += !result.l1_hit;
        dram_fills += result.memory_access;
        return delta;
    }
};

struct LineEvidence : DemandSeries {
    std::string file;
    uint32_t line = 0;
    uint64_t function_id = 0, tlb_misses = 0;
    uint64_t compulsory = 0, capacity = 0, conflict = 0, unclassified = 0;
    // The last 1,000 accesses at this site contain 999 steps. Tally on export.
    std::vector<uint8_t> recent;
    std::array<uint64_t, 32> interval_misses{};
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
    // Value-initialized by operator[]. Row 16 denotes an unsampled line.
    struct Seen { uint64_t last : 56, row : 8; };
    std::unordered_map<uint64_t, Seen> seen_;
public:
    // The first 16 distinct line bases remain fixed as windows merge in pairs.
    struct Window {
        uint64_t count = 0, misses = 0, fills = 0;
        std::array<uint64_t, 16> touches{};
        // L1D, L2, L3. Negative means absent, unprobed rows stay unknown.
        std::array<std::array<int, 3>, 16> ways{};
        // Borrow stable rows from lines_ until reset. Only retain interval touches.
        std::array<const LineEvidence*, 16> last_source{};
        uint16_t dirty = 0;
        size_t probed = 0;
        uint64_t end_cycles = 0;
        void snapshot(const CacheSystem &cache, const std::vector<uint64_t> &lines, uint64_t cycles) {
            dirty = 0;
            probed = lines.size();
            end_cycles = cycles;
            for (size_t i = 0; i < lines.size(); ++i) {
                const auto address = lines[i];
                bool modified;
                ways[i] = {cache.get_l1d().way(address, &modified), cache.get_l2().way(address),
                           cache.get_l3() ? cache.get_l3()->way(address) : -1};
                if (modified) dirty |= 1u << i;
            }
        }
        void merge(const Window &other) {
            probed = other.probed;
            ways = other.ways;
            dirty = other.dirty;
            end_cycles = other.end_cycles;
            count += other.count; misses += other.misses; fills += other.fills;
            for (size_t i = 0; i < touches.size(); ++i) {
                touches[i] += other.touches[i];
                if (other.touches[i]) last_source[i] = other.last_source[i];
            }
        }
    };
    std::unordered_map<uint64_t, DemandSeries> functions;
    mutable std::array<Window, 32> windows{};
    std::vector<uint64_t> addresses;
    uint64_t width = 16;
    size_t interval = 0;
    const uint64_t cycle_target;
    uint64_t accesses = 0, dram_fills = 0, store_fills = 0, omitted_accesses = 0;
    explicit MemoryEvidence(const CacheHierarchyConfig& config, unsigned cycles = 0) : config_(config), cycle_target(cycles) {}
    MemoryEvidence(const MemoryEvidence &other)
        : config_(other.config_), lines_(other.lines_), sets_(other.sets_), seen_(other.seen_),
          functions(other.functions), windows(other.windows), addresses(other.addresses),
          width(other.width), interval(other.interval), cycle_target(other.cycle_target),
          accesses(other.accesses), dram_fills(other.dram_fills), store_fills(other.store_fills),
          omitted_accesses(other.omitted_accesses) {
        for (auto &window : windows)
            for (auto &row : window.last_source)
                if (row) row = &lines_.corresponding(*row);
    }
    const CacheHierarchyConfig& config() const { return config_; }
    void reset() { windows = {}; width = 16; interval = 0; addresses.clear(); functions.clear(); lines_.clear(); sets_.clear(); seen_.clear(); accesses = dram_fills = store_fills = omitted_accesses = 0; }
    // Freeze a partial interval before unrelated work or an intermediate read.
    // A later demand invalidates the snapshot until that boundary is known.
    void snapshot_pending(const CacheSystem &cache, const PipelineModel &pipeline) const {
        if (interval < windows.size() && windows[interval].count) {
            auto &w = windows[interval];
            if (!w.probed) w.snapshot(cache, addresses, pipeline.finish().total_cycles());
        }
    }
    void snapshot_if_full(const CacheSystem &cache, const PipelineModel &pipeline) {
        auto &w = windows[interval];
        if (!cycle_target && w.count < width) return;
        const auto cycles = pipeline.finish().total_cycles();
        const auto start = interval ? windows[interval - 1].end_cycles : 0;
        if (cycle_target && cycles - start < cycle_target * (width / 16)) return;
        w.snapshot(cache, addresses, cycles);
        ++interval;
    }
    void record(const TraceEvent& event, uint64_t address, const SystemAccessResult& result,
                const CacheStats& before, const CacheStats& after, bool prefetched, bool is_write) {
        if (interval == windows.size()) {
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
            interval /= 2;
        }
        auto &window = windows[interval];
        window.probed = 0;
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
        // Reuse the same lookup for the competing line and its replacement.
        auto competitor = sets_.find(set);
        // Only the first observation or latest miss is shown. Hits still
        // advance the global reuse and competition history for future misses.
        if (event.function_id && (functions.size() < 512 || functions.count(event.function_id)))
            functions[event.function_id].observe(address, config_.l1_data.line_size, result);
        auto *row = lines_.get(event, 512);
        if (seen.row < window.touches.size()) window.last_source[seen.row] = row;
        if (row) {
            auto& line = *row;
            if (!result.l1_hit || !line.accesses) {
                auto& sample = line.sample;
                sample.reuse_gap.reset();
                sample.stride_bytes.reset();
                sample.competing_address.reset();
                sample.competing_file.clear();
                sample.competing_line = 0;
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
                if (competitor != sets_.end() && competitor->second.address != address) {
                    const auto &prev = competitor->second;
                    sample.competing_address = prev.address;
                    sample.competing_file = prev.file;
                    sample.competing_line = prev.line;
                }
            }
            if (!line.accesses) line.function_id = event.function_id;
            else if (line.function_id != event.function_id) line.function_id = 0;
            const auto stride = line.observe(address, config_.l1_data.line_size, result, &line.recent);
            if (!result.dtlb_hit) ++line.tlb_misses;
            if (!result.l1_hit) {
                line.sample.stride_bytes = stride;
                ++line.interval_misses[interval];
            }
        } else ++omitted_accesses;

        seen.last = accesses;
        if (seen_.size() >= 65536) {
            auto current = seen;
            seen_.clear();
            seen_.emplace(address, current);
        }
        if (competitor == sets_.end()) {
            if (sets_.size() >= 65536) return;
            competitor = sets_.try_emplace(set).first;
        }
        auto &last = competitor->second;
        last.address = address;
        if (last.file != event.file) last.file = event.file;
        last.line = event.line;
    }
    auto ranked(size_t limit = 24) const {
        return ranking::top(lines_, limit, ranking::by_misses);
    }
    std::vector<LineEvidence> hottest(size_t limit = 24) const {
        return ranking::copy(ranked(limit));
    }
};
