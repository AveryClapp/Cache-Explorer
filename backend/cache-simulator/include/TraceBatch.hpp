#pragma once

#include "TraceEvent.hpp"
#include <algorithm>
#include <deque>
#include <memory>
#include <stdexcept>
#include <unordered_map>
#include <vector>

// Thread count can change up to the last record. Retain only replay inputs
// while waiting to choose the processor. Segment hashing reads records directly.
class TraceBatch {
  static constexpr size_t block_size = 4096;
  struct Pattern : TraceOperation {
    uint32_t size, thread_id;
    uint64_t address, src_address;
  };

  // A column starts constant. Varying source lines, thread ids and sizes
  // commonly share all but the low byte. Widen once on the first exception.
  template<class T> struct Column {
    T initial{};
    std::unique_ptr<uint8_t[]> low;
    std::unique_ptr<T[]> wide;

    void set(size_t i, T value) {
      if (!i) { initial = value; return; }
      if (!low && !wide && value == initial) return;
      if (!wide) {
        if ((value ^ initial) < 256) {
          if (!low) {
            low = std::make_unique<uint8_t[]>(block_size);
            std::fill_n(low.get(), i, static_cast<uint8_t>(initial));
          }
          low[i] = static_cast<uint8_t>(value);
          return;
        }
        wide = std::make_unique<T[]>(block_size);
        for (size_t j = 0; j < i; ++j) wide[j] = low ? unpack(j) : initial;
        low.reset();
      }
      wide[i] = value;
    }
    T unpack(size_t i) const { return (initial & ~T(255)) | low[i]; }
    T operator[](size_t i) const { return low ? unpack(i) : wide ? wide[i] : initial; }
  };

  // A single copy or attributed instruction should not allocate metadata
  // for all 4096 rows. Keep random access for segment hashing.
  template<class T> struct SparseColumn {
    static constexpr size_t chunk = 128;
    std::vector<std::unique_ptr<T[]>> pages;

    void set(size_t i, const T &value) {
      if (pages.empty()) pages.resize(block_size / chunk);
      auto &page = pages[i / chunk];
      if (!page) page = std::make_unique<T[]>(chunk);
      page[i % chunk] = value;
    }
    T operator[](size_t i) const {
      if (pages.empty() || !pages[i / chunk]) return {};
      return pages[i / chunk][i % chunk];
    }
  };

  struct Block {
    // Ordinary aligned loads and stores use the free address bit. Materialize
    // full operations once per block if any event needs that bit or flags.
    std::vector<uint16_t> rows;
    std::vector<TraceOperation> ops;
    TraceOperation operation(size_t i) const {
      if (!ops.empty()) return ops[i];
      TraceOperation op{};
      op.is_write = rows[i] & 1;
      return op;
    }
    void append(const TraceEvent &e) {
      if (ops.empty()) {
        if (!(e.address & 1) && !e.is_icache && !e.is_prefetch && !e.is_vector &&
            !e.is_atomic && !e.is_rmw && !e.is_cmpxchg && !e.is_memcpy &&
            !e.is_memset && !e.is_memmove && !e.is_branch && !e.prefetch_hint) {
          rows.push_back(static_cast<uint16_t>(e.address | e.is_write));
          return;
        }
        ops.reserve(block_size);
        ops.resize(rows.size());
        for (size_t i = 0; i < rows.size(); ++i) {
          ops[i].is_write = rows[i] & 1;
          rows[i] &= 0xfffe;
        }
      }
      ops.push_back(e);
      rows.push_back(static_cast<uint16_t>(e.address));
    }
    Column<uint16_t> file_ids, sizes, middle_address;
    Column<uint32_t> threads, lines, high_address;
    uint64_t address(size_t i) const {
      return (uint64_t(high_address[i]) << 32) | (uint64_t(middle_address[i]) << 16) | (rows[i] & (ops.empty() ? 0xfffe : 0xffff));
    }
    uint32_t size(size_t i) const {
      return sizes[i] == UINT16_MAX ? large_sizes[i] : sizes[i];
    }
    SparseColumn<uint32_t> large_sizes;
    SparseColumn<uint64_t> sources;
    std::unordered_map<std::string, uint16_t> names;
    std::vector<const std::string *> files;
    SparseColumn<std::optional<TraceCodeLocation>> locations;
    SparseColumn<std::optional<bool>> directions;

    Block() { rows.reserve(block_size); }
    uint16_t intern(const std::string &file) {
      if (!rows.empty()) {
        auto last = file_ids[rows.size() - 1];
        if (*files[last] == file) return last;
      }
      const auto [it, added] = names.try_emplace(file, files.size());
      if (added) files.push_back(&it->first);
      return it->second;
    }
  };

  std::deque<Block> blocks;
  size_t count = 0;
  bool function_trace;

public:
  explicit TraceBatch(bool functions = false) : function_trace(functions) {}
  TraceBatch(const TraceBatch &) = delete;
  TraceBatch &operator=(const TraceBatch &) = delete;

  void enable_function_tags() { function_trace = true; }

  void append(const TraceEvent &e) {
    // Parsed branches encode the site in address and the outcome in size.
    if (e.is_branch && (e.branch_id != e.address || e.branch_taken != (e.size != 0)))
      throw std::invalid_argument("Inconsistent branch record");
    if (count % block_size == 0) blocks.emplace_back();
    auto &b = blocks.back();
    const auto i = b.rows.size();
    b.file_ids.set(i, b.intern(e.file));
    b.threads.set(i, e.thread_id);
    b.lines.set(i, e.line);
    b.middle_address.set(i, static_cast<uint16_t>(e.address >> 16));
    b.high_address.set(i, static_cast<uint32_t>(e.address >> 32));
    if (e.src_address) b.sources.set(i, e.src_address);
    if (e.code_location) b.locations.set(i, e.code_location);
    if (e.branch_backward) b.directions.set(i, e.branch_backward);
    if (e.size >= UINT16_MAX) b.large_sizes.set(i, e.size);
    b.sizes.set(i, static_cast<uint16_t>(std::min<uint32_t>(e.size, UINT16_MAX)));
    b.append(e);
    ++count;
  }

  void clear() { blocks.clear(); count = 0; }
  bool empty() const { return count == 0; }
  size_t size() const { return count; }
  Pattern operator[](size_t i) const {
    const auto &b = blocks[i / block_size];
    const auto j = i % block_size;
    const auto r = b.operation(j);
    return {r, b.size(j), b.threads[j], b.address(j), b.sources[j]};
  }

  template <class Processor>
  void replay(Processor &processor, size_t first, size_t end) const {
    TraceEvent e;
    const std::string *file = nullptr;
    while (first < end) {
      const auto &b = blocks[first / block_size];
      const auto offset = first % block_size;
      const auto length = std::min(end - first, block_size - offset);
      for (size_t j = offset; j < offset + length; ++j) {
        const auto row = b.operation(j);
        const auto *name = b.files[b.file_ids[j]];
        if (file != name) {
          file = name;
          // Decode once per change of interned name, without another column
          // per event. Ordinary traces always retain literal filenames.
          e.file = *name;
          if (function_trace) e.decode_function_tag();
        }
        static_cast<TraceOperation &>(e) = row;
        e.address = b.address(j);
        e.src_address = b.sources[j];
        e.size = b.size(j);
        e.line = b.lines[j];
        e.thread_id = b.threads[j];
        e.branch_id = row.is_branch ? e.address : 0;
        e.branch_taken = row.is_branch && e.size != 0;
        e.branch_backward = b.directions[j];
        e.code_location = b.locations[j];
        processor.process(e);
      }
      first += length;
    }
  }

  template<class Processor>
  void drain(Processor &processor, size_t tail = 0) {
    while (!blocks.empty()) {
      const auto n = blocks.front().rows.size();
      if (count - n < tail) break;
      replay(processor, 0, n);
      blocks.pop_front();
      count -= n;
    }
  }
};
