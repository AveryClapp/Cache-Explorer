#pragma once

#include <cstdint>
#include <limits>
#include <stdexcept>
#include <vector>

struct MemoryAccess {
  uint64_t address;
  uint32_t size;
  bool is_write;

  [[nodiscard]] uint64_t end_address() const {
    if (size == 0)
      return address;
    const uint64_t extent = static_cast<uint64_t>(size) - 1;
    if (extent > std::numeric_limits<uint64_t>::max() - address)
      return std::numeric_limits<uint64_t>::max();
    return address + extent;
  }
};

struct CacheLineAccess {
  uint64_t line_address;
  uint64_t access_address;
  bool is_write;
};

template <typename Visit>
inline uint64_t visit_cache_lines(const MemoryAccess &access, int line_size, Visit visit) {
  constexpr uint64_t max_lines_per_access = 262144;

  if (access.size == 0 || line_size <= 0 ||
      (line_size & (line_size - 1)) != 0)
    return 0;

  uint64_t line_mask = ~(static_cast<uint64_t>(line_size) - 1);
  uint64_t start_line = access.address & line_mask;
  uint64_t end_line = access.end_address() & line_mask;
  const uint64_t line_count =
      ((end_line - start_line) / static_cast<uint64_t>(line_size)) + 1;
  if (line_count > max_lines_per_access)
    throw std::length_error("Memory access spans too many cache lines");
  for (uint64_t line = start_line;; line += line_size) {
    visit(CacheLineAccess{line, access.address > line ? access.address : line, access.is_write});
    if (line == end_line) break;
  }
  return line_count;
}

inline std::vector<CacheLineAccess>
split_access_to_cache_lines(const MemoryAccess &access, int line_size) {
  std::vector<CacheLineAccess> lines;
  visit_cache_lines(access, line_size, [&](auto line) { lines.push_back(line); });
  return lines;
}
