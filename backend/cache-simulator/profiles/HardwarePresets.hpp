#pragma once
#include "CacheConfig.hpp"

inline CacheHierarchyConfig make_intel_12th_gen_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::PLRU),
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),
      .l2 = CacheConfig::data(1024, 8, EvictionPolicy::PLRU),
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::PLRU),
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default(),
      .latency = LatencyConfig::intel_default()};
}

inline CacheHierarchyConfig make_amd_zen4_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(1024, 8, EvictionPolicy::LRU),
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::PLRU),
      .inclusion_policy = InclusionPolicy::Exclusive,
      .prefetch = PrefetchConfig::amd_default(),
      .latency = LatencyConfig::amd_default()};
}

inline CacheHierarchyConfig make_apple_m_series_config() {
  return {
      .l1_data = CacheConfig::data(64, 8, EvictionPolicy::PLRU),
      .l1_inst = CacheConfig::instruction(128, 8, EvictionPolicy::PLRU),
      .l2 = CacheConfig::data(4096, 16, EvictionPolicy::PLRU),
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::PLRU),
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::apple_default(),
      .latency = LatencyConfig::apple_default(),
      .issue_width = 8,
      .rob_size = 256,
      .branch_mispredict_penalty = 11};
}

// Intel 14th Gen (Raptor Lake Refresh) - P-cores
inline CacheHierarchyConfig make_intel_14th_gen_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),  // 48KB L1D per P-core
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),
      .l2 = CacheConfig::data(2048, 16, EvictionPolicy::PLRU),  // 2MB L2 per P-core
      .l3 = CacheConfig::data(36864, 18, EvictionPolicy::PLRU),  // 36MB shared L3
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default()};
}

// AMD Zen 3 (Ryzen 5000 series)
inline CacheHierarchyConfig make_amd_zen3_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(512, 8, EvictionPolicy::LRU),  // 512KB L2 per core
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::LRU),  // 32MB shared L3 (per CCX)
      .inclusion_policy = InclusionPolicy::Exclusive,
      .prefetch = PrefetchConfig::amd_default()};  // Zen uses victim cache
}

// AWS Graviton 3 (ARM Neoverse V1)
inline CacheHierarchyConfig make_aws_graviton3_config() {
  return {
      .l1_data = CacheConfig::data(64, 4, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(64, 4, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(1024, 8, EvictionPolicy::LRU),  // 1MB L2 per core
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::LRU),  // 32MB shared L3
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::arm_default(),
      .issue_width = 5,
      .rob_size = 160};
}

// Apple M2 Pro/Max
inline CacheHierarchyConfig make_apple_m2_config() {
  return {
      .l1_data = CacheConfig::data(128, 8, EvictionPolicy::PLRU),  // 128KB L1D (P-cores)
      .l1_inst = CacheConfig::instruction(192, 6, EvictionPolicy::PLRU),  // 192KB L1I (P-cores)
      .l2 = CacheConfig::data(16384, 16, EvictionPolicy::PLRU),  // 16MB shared L2 (P-core cluster)
      .l3 = CacheConfig::data(24576, 12, EvictionPolicy::PLRU),  // 24MB SLC (System Level Cache)
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::apple_default(),
      .issue_width = 8,
      .rob_size = 256,
      .branch_mispredict_penalty = 11};
}

// Embedded/IoT (typical Cortex-A53)
inline CacheHierarchyConfig make_embedded_config() {
  return {
      .l1_data = CacheConfig::data(32, 4, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(32, 2, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(512, 8, EvictionPolicy::LRU),
      .l3 = CacheConfig::data(0, 1, EvictionPolicy::LRU),  // No L3
      .inclusion_policy = InclusionPolicy::Inclusive,
      .prefetch = PrefetchConfig::none(),  // Simple embedded, minimal prefetch
      .issue_width = 2,
      .rob_size = 48,
      .branch_mispredict_penalty = 8};
}

// Intel Xeon Scalable (Ice Lake Server)
inline CacheHierarchyConfig make_intel_xeon_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),
      .l2 = CacheConfig::data(1280, 20, EvictionPolicy::PLRU),  // 1.25MB L2 per core
      .l3 = CacheConfig::data(49152, 12, EvictionPolicy::PLRU),  // 48MB shared L3
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default(),
      .issue_width = 6,
      .rob_size = 320};
}

// Intel Xeon Platinum 8488C (Sapphire Rapids) - AWS c7i instance
// Based on /sys/devices/system/cpu/cpu0/cache/
// Note: L3 adjusted for power-of-2 sets (simulator requirement)
// Real: 105MB/15-way (114688 sets) → Sim: 96MB/12-way (131072 sets)
inline CacheHierarchyConfig make_xeon_8488c_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),  // 48KB L1D per core (64 sets)
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),  // 32KB L1I per core (64 sets)
      .l2 = CacheConfig::data(2048, 16, EvictionPolicy::PLRU),  // 2MB L2 per core (2048 sets)
      .l3 = CacheConfig::data(98304, 12, EvictionPolicy::PLRU),  // 96MB shared L3 (131072 sets), Adjusted from 15 for power-of-2 sets
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default(),
      .issue_width = 6,
      .rob_size = 320};
}

// AMD EPYC (Milan/Genoa)
inline CacheHierarchyConfig make_amd_epyc_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(512, 8, EvictionPolicy::LRU),
      .l3 = CacheConfig::data(262144, 16, EvictionPolicy::LRU),  // 256MB shared L3 (full socket)
      .inclusion_policy = InclusionPolicy::Exclusive,
      .prefetch = PrefetchConfig::amd_default(),
      .issue_width = 6,
      .rob_size = 320};
}

// Raspberry Pi 4 (Cortex-A72)
inline CacheHierarchyConfig make_raspberry_pi4_config() {
  return {
      .l1_data = CacheConfig::data(32, 2, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(48, 3, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(1024, 16, EvictionPolicy::LRU),  // 1MB shared L2
      .l3 = CacheConfig::data(0, 1, EvictionPolicy::LRU),  // No L3
      .inclusion_policy = InclusionPolicy::Inclusive,
      .prefetch = PrefetchConfig::arm_default(),
      .issue_width = 2,
      .rob_size = 48,
      .branch_mispredict_penalty = 8};
}

// Apple M3 Pro/Max (latest)
inline CacheHierarchyConfig make_apple_m3_config() {
  return {
      .l1_data = CacheConfig::data(128, 8, EvictionPolicy::PLRU),  // 128KB L1D (P-cores)
      .l1_inst = CacheConfig::instruction(192, 6, EvictionPolicy::PLRU),  // 192KB L1I (P-cores)
      .l2 = CacheConfig::data(32768, 16, EvictionPolicy::PLRU),  // 32MB shared L2 (P-core cluster)
      .l3 = CacheConfig::data(32768, 16, EvictionPolicy::PLRU),  // 32MB SLC
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::apple_default(),
      .issue_width = 8,
      .rob_size = 256,
      .branch_mispredict_penalty = 11};
}

inline CacheHierarchyConfig make_educational_config() {
  return {
      .l1_data = CacheConfig::data(1, 2, EvictionPolicy::LRU),
      .l1_inst = CacheConfig::instruction(1, 2, EvictionPolicy::LRU),
      .l2 = CacheConfig::data(4, 4, EvictionPolicy::LRU),
      .l3 = CacheConfig::data(16, 8, EvictionPolicy::LRU),
      .inclusion_policy = InclusionPolicy::Inclusive,
      .prefetch = PrefetchConfig::none(),  // Educational: no prefetch for clarity
      .latency = LatencyConfig::educational_default(),
      .issue_width = 2,
      .rob_size = 64};
}

// =============================================================================
// RISC-V Presets
// =============================================================================

// SiFive U74 (Application core in HiFive Unmatched, typical RISC-V application core)
// Reference: SiFive U74 Core Complex Manual
inline CacheHierarchyConfig make_sifive_u74_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),  // 32KB L1D per core
      .l1_inst = CacheConfig::instruction(32, 4, EvictionPolicy::LRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(2048, 16, EvictionPolicy::LRU),  // 2MB shared L2 (coherent)
      .l3 = CacheConfig::data(0, 1, EvictionPolicy::LRU),  // No L3 on U74
      .inclusion_policy = InclusionPolicy::Inclusive,
      .prefetch = PrefetchConfig::riscv_default()};
}

// SiFive P670 (High-performance RISC-V application processor)
// Reference: SiFive Performance P670 Core Complex Manual
inline CacheHierarchyConfig make_sifive_p670_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),  // 32KB L1D per core
      .l1_inst = CacheConfig::instruction(32, 4, EvictionPolicy::LRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(256, 8, EvictionPolicy::LRU),  // 256KB private L2 per core
      .l3 = CacheConfig::data(8192, 16, EvictionPolicy::LRU),  // 8MB shared L3 (cluster cache)
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::riscv_default()};
}

// =============================================================================
// Additional Intel Generations
// =============================================================================

// Intel 10th Gen (Ice Lake client) - 10nm, first client Sunny Cove
// Reference: Intel Optimization Manual, wikichip.org
inline CacheHierarchyConfig make_intel_10th_gen_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),  // 48KB L1D per core (12-way)
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(512, 8, EvictionPolicy::PLRU),  // 512KB L2 per core
      .l3 = CacheConfig::data(8192, 16, EvictionPolicy::PLRU),  // 8MB shared L3 (varies by SKU)
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default()};
}

// Intel 11th Gen (Tiger Lake) - 10nm SuperFin, Willow Cove
// Reference: Intel Optimization Manual, wikichip.org
inline CacheHierarchyConfig make_intel_11th_gen_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),  // 48KB L1D per core
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(1280, 20, EvictionPolicy::PLRU),  // 1.25MB L2 per core (major bump from Ice Lake)
      .l3 = CacheConfig::data(12288, 12, EvictionPolicy::PLRU),  // 12MB shared L3 (varies by SKU)
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default()};
}

// Intel 13th Gen (Raptor Lake) - P-cores (Golden Cove based)
// Reference: Intel Optimization Manual, wikichip.org
inline CacheHierarchyConfig make_intel_13th_gen_config() {
  return {
      .l1_data = CacheConfig::data(48, 12, EvictionPolicy::PLRU),  // 48KB L1D per P-core
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::PLRU),  // 32KB L1I per P-core
      .l2 = CacheConfig::data(2048, 16, EvictionPolicy::PLRU),  // 2MB L2 per P-core
      .l3 = CacheConfig::data(36864, 18, EvictionPolicy::PLRU),  // 36MB shared L3 (i9-13900K)
      .inclusion_policy = InclusionPolicy::NINE,
      .prefetch = PrefetchConfig::intel_default()};
}

// =============================================================================
// Additional AMD Presets
// =============================================================================

// AMD Zen 2 (Ryzen 3000 series, Matisse)
// Reference: AMD Software Optimization Guide, wikichip.org
inline CacheHierarchyConfig make_amd_zen2_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),  // 32KB L1D per core (8-way)
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::LRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(512, 8, EvictionPolicy::LRU),  // 512KB L2 per core
      .l3 = CacheConfig::data(16384, 16, EvictionPolicy::LRU),  // 16MB L3 per CCX (32MB per CCD)
      .inclusion_policy = InclusionPolicy::Exclusive,  // AMD victim cache design
      .prefetch = PrefetchConfig::amd_default()};
}

// =============================================================================
// Server Variants
// =============================================================================

// AMD EPYC Genoa (Zen 4 server, 4th Gen EPYC)
// Reference: AMD EPYC 9004 Series Processor Architecture, wikichip.org
inline CacheHierarchyConfig make_amd_epyc_genoa_config() {
  return {
      .l1_data = CacheConfig::data(32, 8, EvictionPolicy::LRU),  // 32KB L1D per core
      .l1_inst = CacheConfig::instruction(32, 8, EvictionPolicy::LRU),  // 32KB L1I per core
      .l2 = CacheConfig::data(1024, 8, EvictionPolicy::LRU),  // 1MB L2 per core (doubled from Milan)
      .l3 = CacheConfig::data(98304, 16, EvictionPolicy::LRU),  // 96MB L3 per CCD (768MB total on 96-core), 12 CCDs x 8 cores x 12MB each = 96MB per CCD
      .inclusion_policy = InclusionPolicy::Exclusive,  // AMD victim cache design
      .prefetch = PrefetchConfig::amd_default()};
}
