#pragma once

#include "MemoryAccess.hpp"
#include "TraceEvent.hpp"
#include <unordered_set>

// Software prefetch statistics
struct SoftwarePrefetchStats {
  uint64_t issued = 0;    // Total prefetches issued
  uint64_t useful = 0;    // Prefetches that were later accessed
  uint64_t redundant = 0; // Prefetches to already-cached lines
  uint64_t evicted = 0;   // Prefetches evicted before use
  [[nodiscard]] double accuracy() const { return issued ? (double)useful / issued : 0; }
};

// Vector/SIMD operation statistics
struct VectorStats {
  uint64_t loads = 0;
  uint64_t stores = 0;
  uint64_t bytes_loaded = 0;
  uint64_t bytes_stored = 0;
  uint64_t cross_line_accesses = 0; // Accesses spanning cache lines
};

// Atomic operation statistics
struct AtomicStats {
  uint64_t load_count = 0;
  uint64_t store_count = 0;
  uint64_t rmw_count = 0;         // fetch_add, fetch_sub, etc.
  uint64_t cmpxchg_count = 0;     // compare-and-swap
  uint64_t contention_events = 0; // High-contention detected
};

// Memory intrinsic statistics
struct MemoryIntrinsicStats {
  uint64_t memcpy_count = 0;
  uint64_t memcpy_bytes = 0;
  uint64_t memset_count = 0;
  uint64_t memset_bytes = 0;
  uint64_t memmove_count = 0;
  uint64_t memmove_bytes = 0;
};

// Shared by both processors. The visitor keeps the cache model and its
// timing rules separate from decoding operations into ordered line accesses.
class AccessTracker {
  std::unordered_set<uint64_t> prefetched;

public:
  SoftwarePrefetchStats software;
  VectorStats vectors;
  AtomicStats atomics;
  MemoryIntrinsicStats memory;

  uint64_t prefetch(uint64_t address, uint32_t line_size) {
    ++software.issued;
    auto line = address / line_size * line_size;
    prefetched.insert(line);
    return line;
  }

  template <typename Visit>
  void process(const TraceEvent &event, uint32_t line_size, Visit visit) {
    auto access = [&](const CacheLineAccess &line) {
      if (!line.is_write && !prefetched.empty())
        software.useful += prefetched.erase(line.line_address);
      visit(line);
    };
    if (event.is_memcpy || event.is_memmove) {
      if (event.is_memcpy) {
        ++memory.memcpy_count;
        memory.memcpy_bytes += event.size;
      } else {
        ++memory.memmove_count;
        memory.memmove_bytes += event.size;
      }
      visit_cache_lines({event.src_address, event.size, false}, line_size, access);
    } else if (event.is_memset) {
      ++memory.memset_count;
      memory.memset_bytes += event.size;
    } else if (event.is_atomic) {
      if (event.is_cmpxchg) ++atomics.cmpxchg_count;
      else if (event.is_rmw) ++atomics.rmw_count;
      else if (event.is_write) ++atomics.store_count;
      else ++atomics.load_count;
    }
    const bool write = event.is_write || event.is_memcpy || event.is_memmove || event.is_memset;
    const auto count = visit_cache_lines({event.address, event.size, write}, line_size, access);
    if (event.is_vector) {
      if (write) {
        ++vectors.stores;
        vectors.bytes_stored += event.size;
      } else {
        ++vectors.loads;
        vectors.bytes_loaded += event.size;
      }
      if (count > 1) ++vectors.cross_line_accesses;
    }
  }
};
