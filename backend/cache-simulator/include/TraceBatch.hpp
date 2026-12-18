#pragma once

#include "TraceEvent.hpp"
#include <deque>
#include <stdexcept>
#include <unordered_map>
#include <vector>

// Thread count can change up to the last record. Retain only replay inputs
// while waiting to choose the processor. Segment hashing reads records directly.
class TraceBatch {
  static constexpr size_t block_size = 4096;
  struct Record : TraceOperation {
    uint16_t file;
    uint32_t size, line, thread_id;
    uint64_t address;
  };
  struct Pattern : Record {
    uint64_t src_address;
  };
  struct Block {
    std::vector<Record> rows;
    std::vector<uint64_t> sources;
    std::unordered_map<std::string, uint16_t> names;
    std::vector<const std::string *> files;
    std::vector<std::optional<TraceCodeLocation>> locations;
    std::vector<std::optional<bool>> directions;

    Block() { rows.reserve(block_size); }
    uint16_t intern(const std::string &file) {
      if (!rows.empty() && *files[rows.back().file] == file) return rows.back().file;
      const auto [it, added] = names.try_emplace(file, files.size());
      if (added) files.push_back(&it->first);
      return it->second;
    }
  };

  std::deque<Block> blocks;
  size_t count = 0;

public:
  TraceBatch() = default;
  TraceBatch(const TraceBatch &) = delete;
  TraceBatch &operator=(const TraceBatch &) = delete;

  void append(const TraceEvent &e) {
    // Parsed branches encode the site in address and the outcome in size.
    if (e.is_branch && (e.branch_id != e.address || e.branch_taken != (e.size != 0)))
      throw std::invalid_argument("Inconsistent branch record");
    if (count % block_size == 0) blocks.emplace_back();
    auto &b = blocks.back();
    if (e.src_address) {
      if (b.sources.empty()) b.sources.resize(block_size);
      b.sources[b.rows.size()] = e.src_address;
    }
    if (e.code_location) {
      if (b.locations.empty()) b.locations.resize(block_size);
      b.locations[b.rows.size()] = e.code_location;
    }
    if (e.branch_backward) {
      if (b.directions.empty()) b.directions.resize(block_size);
      b.directions[b.rows.size()] = e.branch_backward;
    }
    b.rows.push_back({e, b.intern(e.file), e.size, e.line, e.thread_id, e.address});
    ++count;
  }

  bool empty() const { return count == 0; }
  size_t size() const { return count; }
  Pattern operator[](size_t i) const {
    const auto &b = blocks[i / block_size];
    const auto j = i % block_size;
    return {b.rows[j], b.sources.empty() ? 0 : b.sources[j]};
  }

  template <class Processor>
  void replay(Processor &processor, size_t first, size_t end) const {
    TraceEvent e;
    for (size_t i = first; i < end; ++i) {
      const auto &b = blocks[i / block_size];
      const auto j = i % block_size;
      const auto &row = b.rows[j];
      static_cast<TraceOperation &>(e) = row;
      e.address = row.address;
      e.src_address = b.sources.empty() ? 0 : b.sources[j];
      e.size = row.size;
      e.line = row.line;
      e.thread_id = row.thread_id;
      e.file = *b.files[row.file];
      e.branch_id = row.is_branch ? row.address : 0;
      e.branch_taken = row.is_branch && row.size != 0;
      e.branch_backward = b.directions.empty() ? std::nullopt : b.directions[j];
      e.code_location = b.locations.empty() ? std::nullopt : b.locations[j];
      processor.process(e);
    }
  }
};
