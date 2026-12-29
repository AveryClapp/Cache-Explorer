#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "../profiles/CacheConfig.hpp"
#include "Prefetcher.hpp"

struct HardwareProfileMetadata {
    std::string id;
    std::string display_name;
    std::string vendor;
    std::string architecture;
    std::string profile_class;
    std::string model_confidence;
};

struct SimulatorOptions {
    std::string config_name = "intel";
    CacheHierarchyConfig cache_config;
    int num_cores = 0;  // 0 = auto-detect from trace
    PrefetchPolicy prefetch_policy = PrefetchPolicy::NONE;
    int victim_lines = 0;
    std::optional<InclusionPolicy> placement;
    int prefetch_degree = 2;
    bool verbose = false;
    bool json_output = false;
    bool stream_mode = false;
    bool flamegraph_output = false;
    bool fast_mode = false;  // Disable 3C miss classification for performance
    bool parallel_parsing = false;  // Enable parallel trace parsing
    size_t parallel_threads = 0;  // 0 = auto-detect (hardware_concurrency)
    bool cache_segments = false;  // Enable segment caching for repetitive code
    size_t segment_size = 20;  // Number of events per cached segment
    bool show_help = false;
    bool check_config = false;
    // Trace comes from the LLVM runtime, which ends a clean run with a
    // '# hardware-explorer-end' trailer; report traceCompleteness in JSON.
    bool function_trace = false;
    unsigned at_event = 0;
    unsigned timeline_cycles = 0;
    std::string incremental_pair;
    bool expect_trace_end = false;
    bool require_events = false;
    std::vector<std::string> lab;
    bool prefetch_policy_set = false;
    bool prefetch_degree_set = false;

    // Custom cache config values (used when config_name == "custom")
    size_t l1_size = 32768;
    size_t l2_size = 262144;
    size_t l3_size = 8388608;
    int l1_assoc = 8;
    int l2_assoc = 8;
    int l3_assoc = 16;
    int line_size = 64;
};

class ArgParser {
public:
    /// Parse command line arguments and return simulator options
    [[nodiscard]] static SimulatorOptions parse(int argc, char* argv[]);

    /// Print usage/help information to stderr
    static void print_usage(const char* program_name);

    /// Parse prefetch policy name string to enum
    [[nodiscard]] static PrefetchPolicy parse_prefetch_policy(std::string_view name);

    /// Convert prefetch policy enum to string name
    [[nodiscard]] static std::string prefetch_policy_name(PrefetchPolicy policy);

    /// Get cache configuration for a named preset
    [[nodiscard]] static CacheHierarchyConfig get_preset_config(std::string_view name);

    /// Get display metadata for a named hardware profile
    [[nodiscard]] static HardwareProfileMetadata get_profile_metadata(std::string_view name);

    /// Build final cache config from options (handles custom vs preset)
    [[nodiscard]] static CacheHierarchyConfig build_cache_config(const SimulatorOptions& opts);

    /// Apply preset's prefetch config to options if not explicitly overridden
    static void apply_preset_prefetch(SimulatorOptions& opts);
};
