#pragma once

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>

#include "TraceEvent.hpp"

// Bulk stdin reader - reads entire input in large chunks
// Eliminates per-character getc/mutex overhead from std::getline
class BulkReader {
public:
  // Read all of stdin into a single contiguous buffer
  static std::string read_all() {
    std::string buf;
    buf.reserve(64 * 1024 * 1024); // 64MB initial reserve

    char chunk[1024 * 1024]; // 1MB read chunks
    size_t n;
    while ((n = fread(chunk, 1, sizeof(chunk), stdin)) > 0) {
      buf.append(chunk, n);
    }
    return buf;
  }
};

// Preserve the pointer-range entry point while sharing the checked decoder.
inline std::optional<TraceEvent> parse_trace_event_fast(const char *begin, const char *end) {
  if (begin >= end) return std::nullopt;
  return parse_trace_event({begin, static_cast<size_t>(end - begin)});
}

template <typename Callback>
inline void for_each_line(const std::string &buf, Callback &&cb) {
  const char *data = buf.data();
  const char *end = data + buf.size();
  const char *line_start = data;

  while (line_start < end) {
    const char *line_end =
        static_cast<const char *>(memchr(line_start, '\n', end - line_start));
    if (!line_end)
      line_end = end;

    if (line_end > line_start) {
      cb(line_start, line_end);
    }

    line_start = line_end + 1;
  }
}
