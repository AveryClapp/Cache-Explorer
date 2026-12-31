#include "../include/JsonOutput.hpp"
#include <charconv>
#include <cstdio>
#include "../include/PipelineModel.hpp"
#include <algorithm>
#include <iomanip>
#include <sstream>
#include <unordered_map>

namespace {

const char* inclusion_policy_name(InclusionPolicy policy) {
    switch (policy) {
        case InclusionPolicy::Inclusive: return "inclusive";
        case InclusionPolicy::Exclusive: return "exclusive";
        case InclusionPolicy::NINE: return "non-inclusive-non-exclusive";
    }
    return "unknown";
}

const char* eviction_policy_name(EvictionPolicy policy) {
    switch (policy) {
        case EvictionPolicy::LRU: return "lru";
        case EvictionPolicy::PLRU: return "pseudo-lru";
        case EvictionPolicy::RANDOM: return "random";
        case EvictionPolicy::SRRIP: return "srrip";
        case EvictionPolicy::BRRIP: return "brrip";
    }
    return "unknown";
}

const char* write_policy_name(WritePolicy policy) {
    switch (policy) {
        case WritePolicy::Through: return "write-through";
        case WritePolicy::Back: return "write-back";
        case WritePolicy::ReadOnly: return "read-only";
    }
    return "unknown";
}

void write_cache_level_detail(std::ostream& out, const char* name,
                              const CacheConfig& cfg, bool last) {
    out << "        \"" << name << "\": {"
        << "\"sizeKB\": " << cfg.kb_size
        << ", \"associativity\": " << cfg.associativity
        << ", \"lineSize\": " << cfg.line_size
        << ", \"sets\": " << cfg.num_sets()
        << ", \"replacement\": \"" << eviction_policy_name(cfg.policy) << "\""
        << ", \"writePolicy\": \"" << write_policy_name(cfg.write_policy) << "\""
        << "}" << (last ? "\n" : ",\n");
}

void write_bool_field(std::ostream& out, const char* name, bool value, bool last) {
    out << "      \"" << name << "\": " << (value ? "true" : "false")
        << (last ? "\n" : ",\n");
}

std::string hex_address(uint64_t value, int minimum_digits = 1) {
    std::ostringstream out;
    out << "0x" << std::hex << std::nouppercase << std::setfill('0')
        << std::setw(minimum_digits) << value;
    return out.str();
}

uint64_t estimated_memory_stall_cycles(const CodeHotspot& hotspot,
                                       const CacheHierarchyConfig& config) {
    const int hideable = config.issue_width > 0
                             ? config.rob_size / config.issue_width
                             : 0;
    const auto exposed = [&](int latency) -> uint64_t {
        const auto cycles = std::max(0, latency - config.latency.l1_hit - hideable);
        return static_cast<uint64_t>((cycles + config.assumed_mlp - 1) / config.assumed_mlp);
    };
    return (hotspot.l2_hits + hotspot.victim_hits) * exposed(config.latency.l2_hit) +
           hotspot.l3_hits * exposed(config.latency.l3_hit) +
           hotspot.memory_accesses * exposed(config.latency.memory);
}

} // namespace

// ========== Utility Functions ==========

std::string JsonOutput::escape(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char encoded[7];
                    std::snprintf(encoded, sizeof(encoded), "\\u%04x", c);
                    out += encoded;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

const char* JsonOutput::coherence_state_char(CoherenceState state) {
    switch (state) {
        case CoherenceState::Modified: return "M";
        case CoherenceState::Exclusive: return "E";
        case CoherenceState::Shared: return "S";
        case CoherenceState::Invalid: return "I";
    }
    return "I";
}

// ========== Cache State Visualization ==========

void JsonOutput::write_cache_state(std::ostream& out, const CacheLevel& cache,
                                   int core, bool first, bool multicore) {
    const auto& sets = cache.get_sets(false);
    int num_sets = cache.get_num_sets();
    int assoc = cache.get_associativity();

    if (!first) out << ",";
    out << "{\"core\":" << core
        << ",\"sets\":" << num_sets
        << ",\"ways\":" << assoc
        << ",\"lines\":[";

    bool first_line = true;
    for (int set = 0; set < num_sets; set++) {
        for (int way = 0; way < assoc; way++) {
            if (!first_line) out << ",";
            first_line = false;

            if (!sets[set].empty() && sets[set][way].valid) {
                const auto& line = sets[set][way];
                const char* state;
                if (multicore) {
                    state = coherence_state_char(line.coherence_state);
                } else {
                    // Single-core: derive state from dirty bit (M=dirty, E=clean)
                    state = line.dirty ? "M" : "E";
                }
                out << "{\"s\":" << set
                    << ",\"w\":" << way
                    << ",\"v\":1"
                    << ",\"t\":\"0x" << std::hex << line.tag << std::dec << "\""
                    << ",\"st\":\"" << state << "\"}";
            } else {
                out << "{\"s\":" << set << ",\"w\":" << way << ",\"v\":0}";
            }
        }
    }
    out << "]}";
}

// ========== Cache Statistics ==========

void JsonOutput::write_cache_stats(std::ostream& out, const char* name,
                                   const CacheStats& stats, bool last) {
    out << "    \"" << name << "\": {"
        << "\"hits\": " << stats.hits << ", "
        << "\"misses\": " << stats.misses << ", "
        << "\"hitRate\": " << std::fixed << std::setprecision(3) << stats.hit_rate() << ", "
        << "\"writebacks\": " << stats.writebacks << ", "
        << "\"compulsory\": " << stats.compulsory_misses << ", "
        << "\"capacity\": " << stats.capacity_misses << ", "
        << "\"conflict\": " << stats.conflict_misses << "}"
        << (last ? "\n" : ",\n");
}

// ========== TLB Statistics ==========

void JsonOutput::write_tlb_stats(std::ostream& out, const TLBHierarchyStats& stats) {
    out << "  \"tlb\": {\n";
    out << "    \"dtlb\": {\"hits\": " << stats.dtlb.hits
        << ", \"misses\": " << stats.dtlb.misses
        << ", \"hitRate\": " << std::fixed << std::setprecision(3) << stats.dtlb.hit_rate() << "},\n";
    out << "    \"itlb\": {\"hits\": " << stats.itlb.hits
        << ", \"misses\": " << stats.itlb.misses
        << ", \"hitRate\": " << std::fixed << std::setprecision(3) << stats.itlb.hit_rate() << "}\n";
    out << "  },\n";
}

// ========== Timing Statistics ==========

void JsonOutput::write_timing_stats(std::ostream& out, const TimingStats& timing,
                                    uint64_t total_accesses,
                                    const LatencyConfig& latency) {
    out << "  \"timing\": {\n";
    out << "    \"totalCycles\": " << timing.total_cycles << ",\n";
    out << "    \"avgLatency\": " << std::fixed << std::setprecision(2)
        << timing.average_access_latency(total_accesses) << ",\n";
    out << "    \"breakdown\": {\n";
    out << "      \"l1HitCycles\": " << timing.l1_hit_cycles << ",\n";
    out << "      \"l2HitCycles\": " << timing.l2_hit_cycles << ",\n";
    out << "      \"l3HitCycles\": " << timing.l3_hit_cycles << ",\n";
    out << "      \"memoryCycles\": " << timing.memory_cycles << ",\n";
    out << "      \"tlbMissCycles\": " << timing.tlb_miss_cycles << "\n";
    out << "    },\n";
    out << "    \"latencyConfig\": {\n";
    out << "      \"l1Hit\": " << latency.l1_hit << ",\n";
    out << "      \"l2Hit\": " << latency.l2_hit << ",\n";
    out << "      \"l3Hit\": " << latency.l3_hit << ",\n";
    out << "      \"memory\": " << latency.memory << ",\n";
    out << "      \"tlbMissPenalty\": " << latency.tlb_miss_penalty << "\n";
    out << "    }\n";
    out << "  },\n";
}

// ========== Execution Engine Statistics ==========

void JsonOutput::write_execution_stats(
    std::ostream& out, const BranchPredictionStats& branch,
    const std::vector<BranchSiteStats>& hot_branches,
    const PipelineStats& pipeline) {
    out << "  \"execution\": {\n";
    out << "    \"available\": true,\n";
    out << "    \"model\": \"estimated\",\n";
    out << "    \"pipeline\": {\n";
    out << "      \"instructions\": " << pipeline.instructions << ",\n";
    out << "      \"cycles\": " << pipeline.total_cycles() << ",\n";
    out << "      \"ipc\": " << std::fixed << std::setprecision(3) << pipeline.ipc() << ",\n";
    out << "      \"cpi\": " << std::fixed << std::setprecision(3) << pipeline.cpi() << ",\n";
    out << "      \"breakdown\": {\n";
    out << "        \"baseCycles\": " << pipeline.base_cycles << ",\n";
    out << "        \"frontendStallCycles\": " << pipeline.frontend_stall_cycles << ",\n";
    out << "        \"l2StallCycles\": " << pipeline.l2_stall_cycles << ",\n";
    out << "        \"l3StallCycles\": " << pipeline.l3_stall_cycles << ",\n";
    out << "        \"dramStallCycles\": " << pipeline.dram_stall_cycles << ",\n";
    out << "        \"branchStallCycles\": " << pipeline.branch_stall_cycles << ",\n";
    out << "        \"memoryStallCycles\": " << pipeline.memory_stall_cycles() << "\n";
    out << "      }\n";
    out << "    },\n";
    out << "    \"branchPrediction\": {\n";
    out << "      \"total\": " << branch.total << ",\n";
    out << "      \"correct\": " << branch.correct() << ",\n";
    out << "      \"mispredictions\": " << branch.mispredictions << ",\n";
    out << "      \"accuracy\": " << std::fixed << std::setprecision(3) << branch.accuracy() << ",\n";
    out << "      \"mispredictionRate\": " << std::fixed << std::setprecision(3)
        << branch.misprediction_rate() << ",\n";
    out << "      \"hotBranches\": [\n";
    for (size_t i = 0; i < hot_branches.size(); i++) {
        const auto& site = hot_branches[i];
        out << "        {\"file\": \"" << escape(site.file) << "\", "
            << "\"line\": " << site.line << ", "
            << "\"total\": " << site.total << ", "
            << "\"mispredictions\": " << site.mispredictions << ", "
            << "\"mispredictionRate\": " << std::fixed << std::setprecision(3)
            << site.misprediction_rate() << "}"
            << (i + 1 < hot_branches.size() ? ",\n" : "\n");
    }
    out << "      ]\n";
    out << "    }\n";
    out << "  }";
}

void JsonOutput::write_execution_unavailable(std::ostream& out,
                                             std::string_view reason) {
    out << "  \"execution\": {\n";
    out << "    \"available\": false,\n";
    out << "    \"reason\": \"" << escape(reason) << "\"\n";
    out << "  }";
}

void JsonOutput::write_execution_subsystem_stats(
    std::ostream& out, const BranchPredictionStats& branch,
    const std::vector<BranchSiteStats>& hot_branches,
    const PipelineStats& pipeline, const TraceProcessor* processor) {
    out << "  \"subsystems\": {\n";
    out << "    \"execution\": {\n";
    out << "      \"available\": true,\n";
    out << "      \"model\": \"estimated\",\n";
    out << "      \"pipeline\": {\n";
    out << "        \"instructions\": " << pipeline.instructions << ",\n";
    out << "        \"cycles\": " << pipeline.total_cycles() << ",\n";
    out << "        \"ipc\": " << std::fixed << std::setprecision(3) << pipeline.ipc() << ",\n";
    out << "        \"cpi\": " << std::fixed << std::setprecision(3) << pipeline.cpi() << ",\n";
    out << "        \"breakdown\": {\n";
    out << "          \"baseCycles\": " << pipeline.base_cycles << ",\n";
    out << "          \"frontendStallCycles\": " << pipeline.frontend_stall_cycles << ",\n";
    out << "          \"l2StallCycles\": " << pipeline.l2_stall_cycles << ",\n";
    out << "          \"l3StallCycles\": " << pipeline.l3_stall_cycles << ",\n";
    out << "          \"dramStallCycles\": " << pipeline.dram_stall_cycles << ",\n";
    out << "          \"branchStallCycles\": " << pipeline.branch_stall_cycles << ",\n";
    out << "          \"memoryStallCycles\": " << pipeline.memory_stall_cycles() << "\n";
    out << "        }\n";
    out << "      },\n";
    out << "      \"branchPrediction\": {\n";
    out << "        \"total\": " << branch.total << ",\n";
    out << "        \"correct\": " << branch.correct() << ",\n";
    out << "        \"mispredictions\": " << branch.mispredictions << ",\n";
    out << "        \"accuracy\": " << std::fixed << std::setprecision(3) << branch.accuracy() << ",\n";
    out << "        \"mispredictionRate\": " << std::fixed << std::setprecision(3)
        << branch.misprediction_rate() << ",\n";
    out << "        \"hotBranches\": [\n";
    for (size_t i = 0; i < hot_branches.size(); i++) {
        const auto& site = hot_branches[i];
        out << "          {\"file\": \"" << escape(site.file) << "\", "
            << "\"line\": " << site.line << ", "
            << "\"total\": " << site.total << ", "
            << "\"mispredictions\": " << site.mispredictions << ", "
            << "\"mispredictionRate\": " << std::fixed << std::setprecision(3)
            << site.misprediction_rate() << "}"
            << (i + 1 < hot_branches.size() ? ",\n" : "\n");
    }
    out << "        ]\n";
    out << "      }\n";
    out << "    }\n";
    if (processor) write_memory_observations(out, *processor);
    if (processor) write_topology(out, nullptr, processor->get_memory_evidence().config().l3.kb_size > 0);
    out << "  }";
}

void JsonOutput::write_memory_observations(std::ostream& out, const TraceProcessor& processor) {
    const auto& evidence = processor.get_memory_evidence();
    const auto& cfg = evidence.config();
    const auto pipeline = processor.get_pipeline_stats();
    const auto bytes = evidence.dram_fills * cfg.l1_data.line_size;
    const double service = static_cast<double>(bytes) / cfg.bandwidth_bytes_per_cycle;
    const bool available = pipeline.instructions > 0 && pipeline.total_cycles() > 0;
    const double pressure = available ? service / pipeline.total_cycles() : 0;
    // Earlier writers leave std::fixed/setprecision(3) on the stream, which
    // would round small pressures to 0.000. Use full precision here only.
    const auto saved_flags = out.flags();
    const auto saved_precision = out.precision();
    out << std::defaultfloat << std::setprecision(10);
    out << ",\"memorySystem\":{\"available\":true,\"model\":\"estimated\",\"demandAccesses\":" << evidence.accesses
        << ",\"dramDemandFills\":" << evidence.dram_fills << ",\"dramDemandFillBytes\":" << bytes
        << ",\"loadFills\":" << evidence.dram_fills - evidence.store_fills
        << ",\"storeFills\":" << evidence.store_fills
        << ",\"assumedMlp\":" << cfg.assumed_mlp << ",\"assumedBandwidthBytesPerCycle\":" << cfg.bandwidth_bytes_per_cycle
        << ",\"bandwidthServiceCycles\":" << service << ",\"pressureAvailable\":" << (available ? "true" : "false")
        << ",\"bandwidthPressure\":";
    if (available) out << pressure; else out << "null";
    out << ",\"pressureWithoutDramStalls\":";
    if (available && pipeline.total_cycles() > pipeline.dram_stall_cycles)
        out << service / (pipeline.total_cycles() - pipeline.dram_stall_cycles);
    else out << "null";
    out << ",\"saturationWarning\":" << (available && pressure >= 1 ? "true" : "false")
        << ",\"classification\":\"" << (!available ? "insufficient-instruction-trace" : pressure >= .8 ? "bandwidth-pressure" :
            pipeline.memory_stall_cycles() > pipeline.total_cycles() / 2 ? "latency-pressure" : "mixed") << "\""
        << ",\"caveats\":[\"Demand line fills only; excludes prefetch traffic, dirty writebacks and bus protocol overhead.\","
        << "\"Bandwidth is a hypothetical bytes/cycle service capacity, not measured GB/s.\","
        << "\"MLP assumes independent misses; dependency chains, scheduling and actual overlap are not inferred.\"]}";
    out.flags(saved_flags);
    out.precision(saved_precision);
    out << ",\"cacheEvidence\":{\"available\":true,\"model\":\"modeled-with-heuristics\",\"lineSize\":" << cfg.l1_data.line_size
        << ",\"omittedSourceAccesses\":" << evidence.omitted_accesses;
    const auto counts = [&](const DemandSeries &row) {
        out << ",\"accesses\":" << row.accesses << ",\"misses\":" << row.misses
            << ",\"dramFills\":" << row.dram_fills << ",\"transitions\":[";
        for (size_t i = 0; i < row.transitions.size(); ++i) out << (i ? "," : "") << row.transitions[i];
        out << ']';
    };
    if (!evidence.functions.empty()) {
        out << ",\"functionCounts\":[";
        bool first = true;
        std::vector<uint64_t> ids;
        ids.reserve(evidence.functions.size());
        for (const auto &entry : evidence.functions) ids.push_back(entry.first);
        std::sort(ids.begin(), ids.end());
        for (auto id : ids) {
            const auto &row = evidence.functions.at(id);
            if (!first) out << ',';
            first = false;
            out << "{\"id\":\"" << hex_address(id, 16).substr(2) << '"';
            counts(row);
            out << '}';
        }
        out << ']';
    }
    if (evidence.cycle_target)
        out << ",\"intervalTargetCycles\":" << evidence.cycle_target * (evidence.width / 16);
    out << ",\"addresses\":[";
    for (size_t i = 0; i < evidence.addresses.size(); ++i)
        out << (i ? "," : "") << '"' << hex_address(evidence.addresses[i]) << '"';
    out << "],\"windows\":[";
    // Index only sites sampled by the timeline, independent of miss ranking.
    std::unordered_map<const LineEvidence *, size_t> ids;
    std::vector<const LineEvidence *> sites;
    size_t path_bytes = 0;
    uint64_t last_demand = 0;
    for (const auto &w : evidence.windows) {
        if (!w.count) break;
        last_demand = w.end_cycles;
        if (&w != evidence.windows.data()) out << ',';
        out << "{\"accesses\":" << w.count << ",\"misses\":" << w.misses << ",\"fills\":" << w.fills << ",\"touches\":[";
        for (size_t i = 0; i < evidence.addresses.size(); ++i) out << (i ? "," : "") << w.touches[i];
        out << "],\"lastSource\":[";
        for (size_t i = 0; i < evidence.addresses.size(); ++i) {
            if (i) out << ',';
            const auto *site = w.last_source[i];
            if (!site) { out << "null"; continue; }
            if (auto it = ids.find(site); it != ids.end()) out << it->second;
            else if (path_bytes + site->file.size() > 65536) out << "null";
            else {
                path_bytes += site->file.size();
                ids.emplace(site, sites.size());
                out << sites.size();
                sites.push_back(site);
            }
        }
        out << "],\"dirtyL1\":" << w.dirty << ",\"resident\":[";
        for (size_t i = 0; i < w.probed; ++i) {
            const auto &[a, b, c] = w.ways[i];
            out << (i ? "," : "") << ((a >= 0) + 2 * (b >= 0) + 4 * (c >= 0));
        }
        out << "],\"ways\":[";
        for (size_t i = 0; i < w.probed; ++i) {
            const auto &[a, b, c] = w.ways[i];
            out << (i ? ",[" : "[") << a << ',' << b << ',' << c << ']';
        }
        out << ']';
        if (available) out << ",\"endCycles\":" << w.end_cycles;
        out << '}';
    }
    out << "],\"touchSources\":[";
    for (size_t i = 0; i < sites.size(); ++i)
        out << (i ? "," : "") << "{\"file\":\"" << escape(sites[i]->file) << "\",\"line\":" << sites[i]->line << '}';
    out << "]";
    if (available && evidence.accesses && pipeline.total_cycles() > last_demand)
        out << ",\"trailingCycles\":" << pipeline.total_cycles() - last_demand;
    out << ",\"coverage\":\"Top 24 of the first 512 source locations; one observed miss sample per location.\","
        << "\"caveats\":[\"Capacity/conflict classes are the existing simulator heuristic, not counterfactual proof.\","
        << "\"Reuse gap counts intervening demand accesses, not unique-line stack distance; history is bounded.\","
        << "\"A same-set competitor is an observation, not proof of eviction causality.\","
        << "\"Prefetch lateness and pollution are unavailable: this model installs prefetches immediately.\"],\"lines\":[";
    bool first = true;
    for (const auto* entry : evidence.ranked()) {
        const auto &row = *entry;
        if (!first) out << ',';
        first = false;
        const auto& sample = row.sample;
        out << "{\"file\":\"" << escape(row.file) << "\",\"line\":" << row.line << ",\"tlbMisses\":" << row.tlb_misses;
        if (row.function_id) out << ",\"functionId\":\"" << hex_address(row.function_id, 16).substr(2) << '"';
        counts(row);
        if (row.accesses > 1000) {
            std::array<unsigned, 5> counts{};
            for (auto kind : row.recent) ++counts[kind];
            // The first step has no preceding stride inside the selected range.
            if (row.recent[(row.accesses - 1) % row.recent.size()] == 3) {
                --counts[3];
                ++counts[4];
            }
            out << ",\"recentTransitions\":[";
            for (size_t i = 0; i < counts.size(); ++i) out << (i ? "," : "") << counts[i];
            out << ']';
        }
        out << ",\"intervalMisses\":[";
        for (size_t i = 0; i < evidence.windows.size() && evidence.windows[i].count; ++i)
            out << (i ? "," : "") << row.interval_misses[i];
        out << "],\"compulsory\":" << row.compulsory << ",\"capacity\":" << row.capacity << ",\"conflict\":" << row.conflict
            << ",\"unclassified\":" << row.unclassified << ",\"sample\":{\"address\":\"" << hex_address(sample.address)
            << "\",\"set\":" << sample.set << ",\"tag\":\"" << hex_address(sample.tag) << "\",\"hitLevel\":" << sample.hit_level
            << ",\"missClass\":\"" << sample.miss_class << "\",\"prefetched\":" << (sample.prefetched ? "true" : "false")
            << ",\"strideBytes\":";
        if (sample.stride_bytes) out << *sample.stride_bytes; else out << "null";
        out << ",\"reuseGapAccesses\":";
        if (sample.reuse_gap) out << *sample.reuse_gap; else out << "null";
        out << ",\"competitor\":";
        if (sample.competing_address) out << "{\"address\":\"" << hex_address(*sample.competing_address) << "\",\"file\":\""
            << escape(sample.competing_file) << "\",\"line\":" << sample.competing_line << '}';
        else out << "null";
        out << "}}";
    }
    out << "]}";
}

void JsonOutput::write_execution_subsystem_unavailable(std::ostream& out,
                                                       std::string_view reason,
                                                       const MultiCoreCacheSystem* cache) {
    out << "  \"subsystems\": {\n";
    out << "    \"execution\": {\n";
    out << "      \"available\": false,\n";
    out << "      \"reason\": \"" << escape(reason) << "\"\n";
    out << "    }\n";
    out << ",\"memorySystem\":{\"available\":false,\"reason\":\"Detailed single-core execution required\"}"
        << ",\"cacheEvidence\":{\"available\":false,\"reason\":\"Detailed single-core execution required\"}";
    if (cache) write_topology(out, cache, cache->has_shared_l3());
    else out << ",\"topology\":{\"available\":false,\"reason\":\"Detailed simulation required for topology observations\"}";
    out << "  }";
}

void JsonOutput::write_topology(std::ostream& out, const MultiCoreCacheSystem* cache, bool has_l3) {
    out << ",\"topology\":{\"available\":true,\"activeCores\":" << (cache ? cache->get_num_cores() : 1)
        << ",\"l1Scope\":\"private\",\"l2Scope\":\"" << (cache ? "shared-all-cores" : "single-core")
        << "\",\"l3Scope\":\"" << (has_l3 ? (cache ? "shared-all-cores" : "single-core") : "absent")
        << "\",\"threadMapping\":\"" << (cache ? "first-seen round-robin; bounded mapping falls back to thread-id modulo cores" : "single-core")
        << "\",\"caveats\":[\"Trace order is not wall-clock time. Timeline contains the latest 256 observed cross-core snoops, not every instruction.\","
        << "\"Uniform cores with private L1 and shared lower caches; cluster/socket and heterogeneous scheduling are not modeled.\","
        << "\"NUMA, interconnect timing, SMT and multi-core execution cycles are unsupported.\","
        << "\"False-sharing reports identify byte offsets separately; an invalidation alone does not prove false sharing.\"],\"observedEvents\":"
        << (cache ? cache->get_coherence_controller().observed_events() : 0)
        << ",\"omittedEvents\":" << (cache ? cache->get_coherence_controller().observed_events() - cache->get_coherence_controller().history().size() : 0)
        << ",\"events\":[";
    bool first = true;
    if (cache) for (const auto& event : cache->get_coherence_controller().history()) {
        if (!first) out << ',';
        first = false;
        const char* type = event.type == CoherenceEvent::Invalidate ? "invalidate-for-write" : event.type == CoherenceEvent::Writeback ? "modified-data-forward" : "read-shared";
        out << "{\"sequence\":" << event.sequence << ",\"type\":\"" << type << "\",\"address\":\"" << hex_address(event.address)
            << "\",\"sourceCore\":" << event.source_core << ",\"targetCore\":" << event.target_core;
        if (event.type == CoherenceEvent::Invalidate || event.type == CoherenceEvent::BusRead) {
            out << ",\"targetBefore\":\"" << coherence_state_char(event.peer_before)
                << "\",\"targetAfter\":\"" << (event.type == CoherenceEvent::Invalidate ? "I" : "S") << '"';
        }
        out << '}';
    }
    out << "],\"contention\":[";
    first = true;
    if (cache) for (const auto &r : cache->contention()) {
        if (!first) out << ',';
        first = false;
        out << "{\"address\":\"" << hex_address(r.address) << "\",\"invalidatingWrites\":" << r.writes
            << ",\"invalidatedCopies\":" << r.copies
            << ",\"accesses\":" << r.accesses << ",\"byCore\":[";
        for (size_t i = 0; i < r.by_core.size(); ++i) out << (i ? "," : "") << r.by_core[i];
        out << "],\"invalidatedCopiesByWriter\":[";
        for (size_t i = 0; i < r.invalidating_by_core.size(); ++i) out << (i ? "," : "") << r.invalidating_by_core[i];
        out << "]}";
    }
    out << "]}";
}

void JsonOutput::write_bottleneck_summary(std::ostream& out,
                                          const BottleneckSummary& summary) {
    out << "  \"summary\": {\n";
    out << "    \"primaryBottleneck\": \"" << escape(summary.primary_bottleneck) << "\",\n";
    out << "    \"estimatedCycles\": " << summary.estimated_cycles << ",\n";
    out << "    \"bottleneckShare\": " << std::fixed << std::setprecision(3)
        << summary.bottleneck_share << ",\n";
    out << "    \"confidence\": \"" << escape(summary.confidence) << "\",\n";
    out << "    \"reason\": \"" << escape(summary.reason) << "\",\n";
    out << "    \"topSource\": ";
    if (summary.has_top_source) {
        out << "{\"file\": \"" << escape(summary.top_source.file)
            << "\", \"line\": " << summary.top_source.line
            << ", \"subsystem\": \"" << escape(summary.top_source.subsystem)
            << "\", \"cycles\": " << summary.top_source.cycles << "}\n";
    } else {
        out << "null\n";
    }
    out << "  }";
}

void JsonOutput::write_source_annotations(
    std::ostream& out, const std::vector<SourceAnnotation>& annotations) {
    out << "  \"sourceAnnotations\": [\n";
    for (size_t i = 0; i < annotations.size(); i++) {
        const auto& annotation = annotations[i];
        out << "    {\"subsystem\": \"" << escape(annotation.subsystem) << "\", "
            << "\"severity\": \"" << escape(annotation.severity) << "\", "
            << "\"file\": \"" << escape(annotation.file) << "\", "
            << "\"line\": " << annotation.line << ", "
            << "\"label\": \"" << escape(annotation.label) << "\", "
            << "\"detail\": \"" << escape(annotation.detail) << "\", "
            << "\"metrics\": {"
            << "\"cycles\": " << annotation.cycles << ", "
            << "\"totalSourceStallCycles\": " << annotation.total_source_stall_cycles << ", "
            << "\"share\": " << std::fixed << std::setprecision(3)
            << annotation.share << ", "
            << "\"misses\": " << annotation.misses << ", "
            << "\"branchMispredictions\": "
            << annotation.branch_mispredictions << "}}"
            << (i + 1 < annotations.size() ? ",\n" : "\n");
    }
    out << "  ]";
}

// ========== Hot Lines ==========

template<class Row, class WriteMetrics>
static void write_source_rows(std::ostream &out, const std::vector<Row> &hot, WriteMetrics metrics) {
    out << "  \"hotLines\": [\n";
    for (size_t i = 0; i < hot.size(); ++i) {
        const auto &h = hot[i];
        out << "    {\"file\": \"" << JsonOutput::escape(h.file) << "\", "
            << "\"line\": " << h.line << ", "
            << "\"hits\": " << h.hits << ", "
            << "\"misses\": " << h.misses << ", "
            << "\"missRate\": " << std::fixed << std::setprecision(3) << h.miss_rate();
        metrics(h);
        out << "}" << (i + 1 < hot.size() ? ",\n" : "\n");
    }
    out << "  ],\n";
}

void JsonOutput::write_hot_lines(std::ostream& out, const std::vector<SourceStats>& hot,
                                 bool include_execution) {
    write_source_rows(out, hot, [&](const auto &h) {
        out << ", \"memoryMisses\": " << h.memory_misses;
        // Segment caching disables the execution model. Omit unavailable counters.
        if (include_execution)
            out << ", \"stallCycles\": " << h.total_stall_cycles()
                << ", \"branchMispredictions\": " << h.branch_mispredictions;
    });
}

void JsonOutput::write_hot_lines_multicore(std::ostream& out,
                                           const std::vector<MultiCoreSourceStats>& hot) {
    write_source_rows(out, hot, [&](const auto &h) {
        out << ", \"threads\": " << h.threads.size();
    });
}

void JsonOutput::write_trace_completeness(std::ostream& out,
                                          const TraceManifest& manifest,
                                          size_t events_parsed) {
    const bool end_marker = manifest.end.has_value();
    const uint64_t emitted = end_marker ? manifest.end->events_emitted : events_parsed;
    const uint64_t observed = end_marker ? manifest.end->events_observed : events_parsed;
    out << "\"traceCompleteness\":{\"endMarker\":" << (end_marker ? "true" : "false")
        << ",\"limitReached\":" << (observed > emitted ? "true" : "false")
        << ",\"eventsEmitted\":" << emitted
        << ",\"eventsObserved\":" << observed;
    if (emitted != events_parsed)
        out << ",\"countMismatch\":true";
    out << "}";
}

void JsonOutput::write_binary_attribution(
    std::ostream& out, const TraceManifest& manifest,
    const std::vector<CodeHotspot>& hotspots,
    const CacheHierarchyConfig& config) {
    out << "\"capture\":{\"traceFormat\":" << manifest.version;
    if (manifest.capture) {
        const auto& capture = *manifest.capture;
        out << ",\"kind\":\"" << escape(capture.kind) << "\""
            << ",\"target\":\"" << escape(capture.target) << "\""
            << ",\"addressWidth\":" << capture.address_width
            << ",\"sampleRate\":" << capture.sample_rate
            << ",\"eventLimit\":" << capture.event_limit
            << ",\"truncated\":" << (capture.truncated ? "true" : "false");
    }
    out << "},";
    out << "\"images\":[";
    for (size_t i = 0; i < manifest.images.size(); ++i) {
        const auto& image = manifest.images[i];
        if (i > 0) out << ",";
        out << "{\"id\":\"" << escape(image.image_id) << "\""
            << ",\"name\":\"" << escape(image.name) << "\""
            << ",\"sha256\":\"" << escape(image.image_id.substr(7)) << "\""
            << ",\"imageSize\":" << image.end_address - image.loaded_base
            << ",\"loadedBase\":\"" << hex_address(image.loaded_base) << "\""
            << ",\"endAddress\":\"" << hex_address(image.end_address) << "\"}";
    }
    out << "],\"codeHotspots\":[";
    bool first_hotspot = true;
    for (size_t i = 0; i < hotspots.size(); ++i) {
        const auto& hotspot = hotspots[i];
        const auto image = std::find_if(
            manifest.images.begin(), manifest.images.end(), [&](const auto& candidate) {
                return candidate.table_id == hotspot.location.image_table_id;
            });
        if (image == manifest.images.end()) continue;
        if (!first_hotspot) out << ",";
        first_hotspot = false;
        out << "{\"location\":{\"imageId\":\""
            << escape(image->image_id) << "\",\"rva\":\""
            << hex_address(hotspot.location.rva, 8) << "\"}"
            << ",\"navigationConfidence\":\"unresolved\""
            << ",\"metrics\":{\"accesses\":" << hotspot.accesses
            << ",\"reads\":" << hotspot.reads
            << ",\"writes\":" << hotspot.writes
            << ",\"l1dHits\":" << hotspot.l1d_hits
            << ",\"l1dMisses\":" << hotspot.l1d_misses
            << ",\"l1dMissRate\":" << std::fixed << std::setprecision(4)
            << hotspot.l1d_miss_rate()
            << ",\"l2Hits\":" << hotspot.l2_hits;
        if (hotspot.peer_fills) out << ",\"peerFills\":" << hotspot.peer_fills;
        if (hotspot.victim_hits) out << ",\"victimHits\":" << hotspot.victim_hits;
        out << ",\"l3Hits\":" << hotspot.l3_hits
            << ",\"memoryAccesses\":" << hotspot.memory_accesses
            << ",\"estimatedMemoryStallCycles\":";
        if (hotspot.peer_fills) out << "null";
        else out << estimated_memory_stall_cycles(hotspot, config);
        out << "}}";
    }
    out << "]";
}

// ========== Optimization Suggestions ==========

void JsonOutput::write_suggestions(std::ostream& out,
                                   const std::vector<OptimizationSuggestion>& suggestions) {
    out << "  \"suggestions\": [\n";
    for (size_t i = 0; i < suggestions.size(); i++) {
        const auto& s = suggestions[i];
        out << "    {\"type\": \"" << s.type << "\", "
            << "\"severity\": \"" << s.severity << "\", "
            << "\"location\": \"" << escape(s.location) << "\", "
            << "\"message\": \"" << escape(s.message) << "\", "
            << "\"fix\": \"" << escape(s.fix) << "\"}"
            << (i + 1 < suggestions.size() ? ",\n" : "\n");
    }
    out << "  ]";
}

// ========== False Sharing ==========

void JsonOutput::write_false_sharing(std::ostream& out,
                                     const MultiCoreCacheSystem& cache) {
    out << "  \"falseSharing\": [\n";
    bool first_line = true;
    cache.for_each_sharing_line([&](uint64_t address, const auto& history) {
        if (!first_line) out << ",\n";
        first_line = false;
        out << "    {\"cacheLineAddr\": \"0x" << std::hex << address << std::dec << "\", "
            << "\"accessCount\": " << history.total_accesses << ", "
            << "\"accesses\": [";

        struct Samples {
            std::string_view file;
            uint32_t line, byte_offset;
            bool is_write;
            uint64_t count = 0;
        };
        std::unordered_map<uint32_t, Samples> by_thread;
        history.for_each_sample([&](const auto& a) {
            auto& sample = by_thread[a.thread_id];
            // Prefer a write and, for equal access types, a different offset
            // from the first thread. Counts include every recorded access.
            const auto& first = history.samples.front();
            const bool differs = a.thread_id != first.thread_id && a.byte_offset != first.byte_offset;
            if (!sample.count || (a.is_write && !sample.is_write) ||
                (a.is_write == sample.is_write && differs && sample.byte_offset == first.byte_offset))
                sample = {a.file, a.line, a.byte_offset, a.is_write, sample.count};
            sample.count += a.repeats;
        });

        bool first_thread = true;
        for (const auto& [tid, a] : by_thread) {
            if (!first_thread) out << ", ";
            first_thread = false;
            out << "{\"threadId\": " << tid << ", "
                << "\"offset\": " << a.byte_offset << ", "
                << "\"isWrite\": " << (a.is_write ? "true" : "false") << ", "
                << "\"file\": \"" << escape(a.file) << "\", "
                << "\"line\": " << a.line << ", "
                << "\"count\": " << a.count << "}";
        }
        out << "]}";
    });
    if (!first_line) out << "\n";
    out << "  ]";
}

void JsonOutput::write_false_sharing_compact(std::ostream& out,
                                             const MultiCoreCacheSystem& cache) {
    out << ",\"falseSharing\":[";
    bool first = true;
    cache.for_each_sharing_line([&](uint64_t address, const auto& history) {
        if (!first) out << ",";
        first = false;
        out << "{\"addr\":\"0x" << std::hex << address << std::dec << "\""
            << ",\"accesses\":" << history.total_accesses << "}";
    });
    out << "]";
}

// ========== Prefetch Statistics ==========

void JsonOutput::write_prefetch_stats(std::ostream& out, std::string_view policy_name,
                                      int degree, const PrefetchStats& stats) {
    out << ",\n  \"prefetch\": {\n"
        << "    \"policy\": \"" << policy_name << "\",\n"
        << "    \"degree\": " << degree << ",\n"
        << "    \"issued\": " << stats.prefetches_issued << ",\n"
        << "    \"useful\": " << stats.prefetches_useful << ",\n"
        << "    \"accuracy\": " << std::fixed << std::setprecision(3) << stats.accuracy() << "\n"
        << "  }";
}

// ========== Cache Configuration ==========

void JsonOutput::write_cache_config(std::ostream& out, const CacheHierarchyConfig& cfg) {
    out << "  \"cacheConfig\": {\n";
    out << "    \"l1d\": {\"sizeKB\": " << cfg.l1_data.kb_size
        << ", \"assoc\": " << cfg.l1_data.associativity
        << ", \"lineSize\": " << cfg.l1_data.line_size
        << ", \"sets\": " << cfg.l1_data.num_sets() << "},\n";
    out << "    \"l1i\": {\"sizeKB\": " << cfg.l1_inst.kb_size
        << ", \"assoc\": " << cfg.l1_inst.associativity
        << ", \"lineSize\": " << cfg.l1_inst.line_size
        << ", \"sets\": " << cfg.l1_inst.num_sets() << "},\n";
    out << "    \"l2\": {\"sizeKB\": " << cfg.l2.kb_size
        << ", \"assoc\": " << cfg.l2.associativity
        << ", \"lineSize\": " << cfg.l2.line_size
        << ", \"sets\": " << cfg.l2.num_sets() << "},\n";
    out << "    \"l3\": {\"sizeKB\": " << cfg.l3.kb_size
        << ", \"assoc\": " << cfg.l3.associativity
        << ", \"lineSize\": " << cfg.l3.line_size
        << ", \"sets\": " << cfg.l3.num_sets() << "}\n";
    out << "  },\n";
}

void JsonOutput::write_profile_metadata(std::ostream& out,
                                        const HardwareProfileMetadata& profile) {
    out << "  \"profile\": {\n";
    out << "    \"id\": \"" << escape(profile.id) << "\",\n";
    out << "    \"displayName\": \"" << escape(profile.display_name) << "\",\n";
    out << "    \"vendor\": \"" << escape(profile.vendor) << "\",\n";
    out << "    \"architecture\": \"" << escape(profile.architecture) << "\",\n";
    out << "    \"class\": \"" << escape(profile.profile_class) << "\",\n";
    out << "    \"modelConfidence\": \"" << escape(profile.model_confidence) << "\"\n";
    out << "  }";
}

void JsonOutput::write_profile_metadata(std::ostream& out,
                                        const HardwareProfileMetadata& profile,
                                        const CacheHierarchyConfig& cfg,
                                        std::string_view prefetch_policy_name,
                                        int prefetch_degree,
                                        int active_cores, bool shared_hierarchy) {
    const auto& pf = cfg.prefetch;
    const auto& latency = cfg.latency;
    const PipelineConfig pipeline_cfg{
        .issue_width = cfg.issue_width,
        .rob_size = cfg.rob_size,
        .branch_mispredict_penalty = cfg.branch_mispredict_penalty,
        .latency = latency};
    const int cores = active_cores > 0 ? active_cores : 1;
    const char* l2_scope = cores > 1 ? "shared-across-modeled-cores"
                                     : "private-to-modeled-core";
    const char* l3_scope = cfg.l3.kb_size > 0 ? "shared-last-level" : "none";
    const char* coherence = cores > 1 ? "mesi" : "not-applicable";

    out << "  \"profile\": {\n";
    out << "    \"id\": \"" << escape(profile.id) << "\",\n";
    out << "    \"displayName\": \"" << escape(profile.display_name) << "\",\n";
    out << "    \"vendor\": \"" << escape(profile.vendor) << "\",\n";
    out << "    \"architecture\": \"" << escape(profile.architecture) << "\",\n";
    out << "    \"class\": \"" << escape(profile.profile_class) << "\",\n";
    out << "    \"modelConfidence\": \"" << (cfg.lab_overrides.empty() ? escape(profile.model_confidence) : "experimental") << "\",\n";
    out << "    \"labOverrides\": {";
    bool first_override = true;
    for (const auto& [key, value] : cfg.lab_overrides) {
        if (!first_override) out << ',';
        first_override = false;
        out << '"' << escape(key) << "\":\"" << escape(value) << '"';
    }
    out << "},\n";
    out << "    \"details\": {\n";
    out << "      \"cache\": {\n";
    const auto effective = shared_hierarchy ? InclusionPolicy::NINE : cfg.inclusion_policy;
    out << "        \"effectiveInclusion\": \"" << inclusion_policy_name(effective) << "\",\n";
    out << "        \"inclusion\": \"" << inclusion_policy_name(cfg.preset_inclusion.value_or(cfg.inclusion_policy)) << "\",\n";
    out << "        \"levels\": {\n";
    write_cache_level_detail(out, "l1d", cfg.l1_data, false);
    write_cache_level_detail(out, "l1i", cfg.l1_inst, false);
    write_cache_level_detail(out, "l2", cfg.l2, false);
    write_cache_level_detail(out, "l3", cfg.l3, true);
    out << "        }\n";
    out << "      },\n";
    out << "      \"tlb\": {\n";
    out << "        \"dtlb\": {\"entries\":" << cfg.dtlb.entries << ",\"associativity\":" << cfg.dtlb.associativity << ",\"pageSize\":" << cfg.dtlb.page_size << "},\n";
    out << "        \"itlb\": {\"entries\":" << cfg.itlb.entries << ",\"associativity\":" << cfg.itlb.associativity << ",\"pageSize\":" << cfg.itlb.page_size << "}\n";
    out << "      },\n";
    out << "      \"prefetch\": {\n";
    out << "        \"activePolicy\": \"" << escape(prefetch_policy_name) << "\",\n";
    out << "        \"activeDegree\": " << prefetch_degree << ",\n";
    write_bool_field(out, "l1Stream", pf.l1_stream_prefetch, false);
    write_bool_field(out, "l1Stride", pf.l1_stride_prefetch, false);
    out << "        \"l1Degree\": " << pf.l1_prefetch_degree << ",\n";
    write_bool_field(out, "l2Stream", pf.l2_stream_prefetch, false);
    write_bool_field(out, "l2Adjacent", pf.l2_adjacent_prefetch, false);
    out << "        \"l2Degree\": " << pf.l2_prefetch_degree << ",\n";
    out << "        \"l2Streams\": " << pf.l2_max_streams << ",\n";
    out << "        \"l2MaxDistance\": " << pf.l2_max_distance << ",\n";
    write_bool_field(out, "l3Prefetch", pf.l3_prefetch, false);
    write_bool_field(out, "pointerPrefetch", pf.pointer_prefetch, false);
    write_bool_field(out, "dynamicDegree", pf.dynamic_degree, true);
    out << "      },\n";
    out << "      \"executionCore\": {\n";
    out << "        \"model\": \"analytical-ooo\",\n";
    out << "        \"issueWidth\": " << pipeline_cfg.issue_width << ",\n";
    out << "        \"robSize\": " << pipeline_cfg.rob_size << ",\n";
    out << "        \"hideableCycles\": " << pipeline_cfg.hideable_cycles() << ",\n";
    out << "        \"branchMispredictPenalty\": "
        << pipeline_cfg.branch_mispredict_penalty << ",\n";
    out << "        \"branchPredictor\": \"" << escape(cfg.branch_predictor) << "\",\n";
    out << "        \"branchPredictorEntries\": 1024\n";
    out << "      },\n";
    out << "      \"memory\": {\n";
    out << "        \"l1HitCycles\": " << latency.l1_hit << ",\n";
    out << "        \"l2HitCycles\": " << latency.l2_hit << ",\n";
    out << "        \"l3HitCycles\": " << latency.l3_hit << ",\n";
    out << "        \"dramCycles\": " << latency.memory << ",\n";
    out << "        \"tlbMissPenaltyCycles\": " << latency.tlb_miss_penalty << ",\n";
    out << "        \"assumedMlp\":" << cfg.assumed_mlp << ",\"assumedBandwidthBytesPerCycle\":" << cfg.bandwidth_bytes_per_cycle << '\n';
    out << "      },\n";
    out << "      \"topology\": {\n";
    out << "        \"activeCores\": " << cores << ",\n";
    out << "        \"l1Scope\": \"private-per-core\",\n";
    out << "        \"l2Scope\": \"" << l2_scope << "\",\n";
    out << "        \"l3Scope\": \"" << l3_scope << "\",\n";
    out << "        \"coherence\": \"" << coherence << "\"\n";
    out << "      }\n";
    out << "    }\n";
    out << "  }";
}

// ========== Coherence Statistics ==========

void JsonOutput::write_coherence_stats(std::ostream& out, const MultiCoreStats& stats) {
    out << "  \"coherence\": {\n";
    out << "    \"invalidations\": " << stats.coherence_invalidations << ",\n";
    out << "    \"modifiedForwards\": " << stats.modified_forwards << ",\n";
    if (stats.peer_fills) out << "    \"peerFills\": " << stats.peer_fills << ",\n";
    if (stats.false_sharing_limited) out << "    \"falseSharingLimited\": true,\n";
    out << "    \"falseSharingEvents\": " << stats.false_sharing_events << "\n";
    out << "  },\n";
}

// ========== Streaming Mode Messages ==========

void JsonOutput::write_stream_start(std::ostream& out, std::string_view config_name,
                                    bool multicore) {
    out << "{\"type\":\"start\",\"config\":\"" << escape(config_name)
        << "\",\"multicore\":" << (multicore ? "true" : "false") << "}\n" << std::flush;
}

void JsonOutput::write_stream_progress(std::ostream& out, size_t event_count,
                                       size_t thread_count, const CacheStats& l1_total,
                                       const CacheStats& l2, const CacheStats& l3,
                                       uint64_t coherence_invalidations,
                                       const std::vector<TimelineEvent>& timeline) {
    out << "{\"type\":\"progress\""
        << ",\"events\":" << event_count
        << ",\"threads\":" << thread_count
        << ",\"l1d\":{\"hits\":" << l1_total.hits << ",\"misses\":" << l1_total.misses << "}"
        << ",\"l2\":{\"hits\":" << l2.hits << ",\"misses\":" << l2.misses << "}"
        << ",\"l3\":{\"hits\":" << l3.hits << ",\"misses\":" << l3.misses << "}"
        << ",\"coherence\":" << coherence_invalidations
        << ",\"timeline\":[";

    // A single copy can expand to many thousands of timeline entries.
    // Batch small writes without materializing the complete JSON frame.
    std::string chunk;
    chunk.reserve(4096);
    auto number = [&](uint64_t value) {
        char digits[20];
        chunk.append(digits, std::to_chars(digits, digits + sizeof digits, value).ptr);
    };
    bool first = true;
    for (const auto& e : timeline) {
        const auto file = escape(e.file);
        auto address = e.address;
        for (unsigned level : e.hit_levels) {
            if (!first) chunk += ',';
            first = false;
            chunk += "{\"i\":";
            number(e.index);
            chunk += e.is_write ? ",\"t\":\"W\",\"l\":" : ",\"t\":\"R\",\"l\":";
            number(level);
            chunk += ",\"a\":";
            number(address);
            address = (address & ~(uint64_t(e.line_size) - 1)) + e.line_size;
            if (!file.empty()) {
                chunk += ",\"f\":\"";
                chunk += file;
                chunk += "\",\"n\":";
                number(e.line);
            }
            chunk += '}';
            if (chunk.size() >= 64 * 1024) {
                out << chunk;
                chunk.clear();
            }
        }
    }
    out << chunk;
    out << "]}\n" << std::flush;
}
