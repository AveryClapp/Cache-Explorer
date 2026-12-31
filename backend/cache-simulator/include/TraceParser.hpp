#pragma once

#include "TraceEvent.hpp"

#include <cstddef>
#include <cstdint>
#include <istream>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

struct TraceImage {
  uint32_t table_id = 0;
  std::string image_id;
  std::string name;
  uint64_t loaded_base = 0;
  uint64_t end_address = 0;
};

struct TraceCodeSite {
  uint32_t table_id = 0;
  uint32_t image_table_id = 0;
  uint64_t rva = 0;
};

struct TraceCapture {
  std::string kind;
  std::string target;
  uint32_t address_width = 0;
  uint32_t sample_rate = 1;
  uint64_t event_limit = 0;
  bool truncated = false;
};

// Trailer written by the LLVM runtime at clean shutdown:
//   # hardware-explorer-end <emitted> <observed>
// Its absence means the traced program terminated abnormally.
struct TraceEnd {
  uint64_t events_emitted = 0;
  uint64_t events_observed = 0;
};

struct TraceManifest {
  uint32_t version = 1;
  bool function_tags = false;
  std::optional<TraceCapture> capture;
  std::optional<TraceEnd> end;
  std::vector<TraceImage> images;
  std::vector<TraceCodeSite> sites;

  bool matches_capture(size_t count, bool require_end = true) const {
    if (!count || (require_end && !end)) return false;
    if (end && (end->events_emitted != count || end->events_observed != count)) return false;
    return !capture || (!capture->truncated && capture->sample_rate == 1 &&
                        (!capture->event_limit || count <= capture->event_limit));
  }
};

enum class TraceLineKind { Ignored, Event, Error };

struct TraceLineResult {
  TraceLineKind kind = TraceLineKind::Ignored;
  std::optional<TraceEvent> event;
  std::string error;
};

// Stateful parser for legacy event streams and versioned trace manifests.
// Callers need only parse each line and inspect the returned kind; image/site
// declaration ordering, bounds, and code-location resolution stay internal.
class TraceParser {
public:
  // Dedicated offline captures cannot contain stdout after the trailer.
  explicit TraceParser(bool terminal_marker = false) : terminal_marker_(terminal_marker) {}
  static constexpr size_t kMaxImages = 4096;
  static constexpr size_t kMaxCodeSites = 1'000'000;
  static constexpr size_t kMaxImageNameBytes = 4096;
  static constexpr size_t kMaxLineBytes = 16 * 1024;
  static constexpr uint32_t kMaxAccessBytes = max_trace_access_bytes;

  TraceLineResult parse_line(std::string_view line);
  // Bounded input reader; nullopt means EOF, Error means stop reading.
  std::optional<TraceLineResult> next(std::istream &input);
  const TraceManifest &manifest() const { return manifest_; }

private:
  TraceLineResult parse_metadata(const std::string &line);
  TraceLineResult parse_end_marker(const std::string &line);
  TraceLineResult fail(const std::string &message) const;
  std::optional<TraceCodeLocation> resolve(uint32_t site_id) const;

  TraceManifest manifest_;
  std::unordered_map<uint32_t, size_t> image_indexes_;
  std::unordered_map<uint32_t, size_t> site_indexes_;
  std::unordered_map<uint32_t, uint64_t> largest_site_rvas_;
  size_t line_number_ = 0;
  bool terminal_marker_;
  bool saw_header_ = false;
  bool saw_event_ = false;
};
