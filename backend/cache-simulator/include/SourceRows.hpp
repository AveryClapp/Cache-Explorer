#pragma once
#include "TraceEvent.hpp"
#include <unordered_map>

// Own the filename so map keys stay valid across event and map lifetimes.
struct SourceKey {
  std::string file;
  uint32_t line;

  bool operator==(const SourceKey &other) const {
    return line == other.line && file == other.file;
  }
};

struct SourceKeyHash {
  size_t operator()(const SourceKey &k) const {
    size_t h = std::hash<std::string>{}(k.file);
    h ^= std::hash<uint32_t>{}(k.line) + 0x9e3779b9 + (h << 6) + (h >> 2);
    return h;
  }
};

// C++17 unordered_map has no heterogeneous lookup. Reuse the probe's
// filename storage across events, copying a key into the table only on insert.
template <typename Row>
class SourceRows {
  std::unordered_map<SourceKey, Row, SourceKeyHash> rows;
  SourceKey probe{};

public:
  Row *get(const TraceEvent &event, size_t limit = SIZE_MAX) {
    if (probe.file != event.file) probe.file = event.file;
    probe.line = event.line;
    if (rows.size() >= limit) {
      auto it = rows.find(probe);
      return it == rows.end() ? nullptr : &it->second;
    }
    auto [it, inserted] = rows.try_emplace(probe);
    if (inserted) {
      it->second.file = event.file;
      it->second.line = event.line;
    }
    return &it->second;
  }

  size_t size() const { return rows.size(); }
  auto begin() { return rows.begin(); }
  auto end() { return rows.end(); }
  auto begin() const { return rows.begin(); }
  auto end() const { return rows.end(); }
  void clear() { rows.clear(); }
};
