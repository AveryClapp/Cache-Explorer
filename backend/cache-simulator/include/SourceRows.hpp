#pragma once
#include "TraceEvent.hpp"
#include <unordered_map>

// Intern filenames once per table. Repeated accesses from the same file
// need one integer lookup and the key never borrows storage from an event.
template <typename Row>
class SourceRows {
  std::unordered_map<std::string, uint32_t> files;
  std::unordered_map<uint64_t, Row> rows;
  std::string_view last_file;
  uint32_t last_id = 0;
  uint64_t last_key = 0;
  Row *last_row = nullptr;

public:
  // A replay checkpoint must own both the rows and their interned keys.
  SourceRows() = default;
  SourceRows(const SourceRows &other) : files(other.files), rows(other.rows) {
    for (auto &[key, row] : rows) row.file = files.find(std::string(row.file))->first;
  }
  const Row &corresponding(const Row &row) const {
    return rows.at((uint64_t(files.at(std::string(row.file))) << 32) | row.line);
  }
  SourceRows &operator=(const SourceRows &) = delete;

  Row *get(const TraceEvent &event, size_t limit = SIZE_MAX) {
    if (!last_id || last_file != event.file) {
      auto it = files.find(event.file);
      if (it == files.end()) {
        if (rows.size() >= limit) return nullptr;
        // The number of distinct files cannot exceed the trace event cap.
        it = files.emplace(event.file, files.size() + 1).first;
      }
      last_file = it->first;
      last_id = it->second;
    }
    const uint64_t key = (uint64_t(last_id) << 32) | event.line;
    if (key == last_key) return last_row;
    if (rows.size() >= limit) {
      auto it = rows.find(key);
      return it == rows.end() ? nullptr : &it->second;
    }
    auto [it, inserted] = rows.try_emplace(key);
    if (inserted) {
      it->second.file = last_file;
      it->second.line = event.line;
    }
    last_key = key;
    last_row = &it->second;
    return last_row;
  }

  size_t size() const { return rows.size(); }
  auto begin() { return rows.begin(); }
  auto end() { return rows.end(); }
  auto begin() const { return rows.begin(); }
  auto end() const { return rows.end(); }
  void clear() { rows.clear(); last_file = {}; last_id = 0; last_key = 0; last_row = nullptr; files.clear(); }
};
