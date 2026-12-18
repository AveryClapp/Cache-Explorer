#pragma once

#include <cstdint>
#include <limits>
#include <string>
#include <optional>
#include <charconv>
#include <string_view>

// Compact reference into a trace's image table. Portable output expands the
// table id to the image's SHA-256 identity.
struct TraceCodeLocation {
  uint32_t image_table_id = 0;
  uint64_t rva = 0;

  bool operator==(const TraceCodeLocation &other) const {
    return image_table_id == other.image_table_id && rva == other.rva;
  }
};

struct TraceEvent {
  // Basic event properties
  bool is_write = false;
  bool is_icache = false;  // true for instruction fetch events
  uint64_t address = 0;
  uint32_t size = 0;
  std::string file;
  uint32_t line = 0;
  uint32_t thread_id = 1;

  // Binary-attribution extensions. code_address is a process-local capture PC
  // and must be normalized before export. code_site_id refers to a v2 trace
  // site table entry, whose stable identity is image + RVA.
  std::optional<uint64_t> code_address;
  std::optional<uint64_t> code_image_base;
  std::optional<uint64_t> code_rva;
  std::optional<uint32_t> code_site_id;
  std::optional<TraceCodeLocation> code_location;

  // Software prefetch hints (__builtin_prefetch)
  bool is_prefetch = false;
  uint8_t prefetch_hint = 0;  // 0=T0 (all), 1=T1 (L2+), 2=T2 (L3), 3=NTA

  // Vector/SIMD operations (AVX, SSE)
  bool is_vector = false;

  // Atomic operations (std::atomic, atomicrmw, cmpxchg)
  bool is_atomic = false;
  bool is_rmw = false;      // Read-modify-write (fetch_add, etc.)
  bool is_cmpxchg = false;  // Compare-and-swap

  // Memory intrinsics (memcpy, memset, memmove)
  bool is_memcpy = false;
  bool is_memset = false;
  bool is_memmove = false;
  uint64_t src_address = 0;  // Source address for memcpy/memmove

  // Control flow: conditional branch direction (for branch prediction)
  // For branch events, `branch_id` is the static branch-site id and
  // `branch_taken` is the runtime direction. `address` is also populated from
  // the trace for backwards compatibility, but branch events are not memory
  // accesses.
  bool is_branch = false;
  uint64_t branch_id = 0;
  bool branch_taken = false;
  // Optional static machine-code target direction, not the runtime outcome.
  // D1 = target below branch PC; D0 = target at/above branch PC. Old LLVM
  // traces omit this because IR block order cannot establish machine layout.
  std::optional<bool> branch_backward;
};

struct EventResult {
  bool l1_hit;
  bool l2_hit;
  bool l3_hit;
  uint64_t address;
  uint32_t size;
  std::string file;
  uint32_t line;
};

template <class UInt>
inline std::optional<UInt> trace_number(std::string_view token, int base) {
  if (token.empty()) return std::nullopt;
  UInt value;
  const auto end = token.data() + token.size();
  const auto parsed = std::from_chars(token.data(), end, value, base);
  if (parsed.ec != std::errc{} || parsed.ptr != end) return std::nullopt;
  return value;
}

inline std::optional<uint32_t> parse_trace_u32(std::string_view token) {
  return trace_number<uint32_t>(token, 10);
}

inline std::optional<uint64_t> parse_trace_u64(std::string_view token, int base) {
  if ((base == 0 || base == 16) && token.size() >= 2 && token[0] == '0' &&
      (token[1] == 'x' || token[1] == 'X')) {
    token.remove_prefix(2);
    base = 16;
  } else if (base == 0) {
    base = !token.empty() && token[0] == '0' ? 8 : 10;
  }
  return trace_number<uint64_t>(token, base);
}

inline bool parse_trace_extension(std::string_view token, TraceEvent &event) {
  if (token.empty()) return false;
  const auto value = token.substr(1);
  switch (token.front()) {
  case 'D':
    if (!event.is_branch || event.branch_backward || (value != "0" && value != "1"))
      return false;
    event.branch_backward = value == "1";
    break;
  case 'T':
    if (value.empty()) return true; // Legacy bare extension.
    if (auto id = parse_trace_u32(value)) event.thread_id = *id;
    else return false;
    break;
  case 'K':
    if (value.empty()) return true;
    if (event.code_site_id) return false;
    event.code_site_id = parse_trace_u32(value);
    return event.code_site_id.has_value();
  case 'B': case 'C': case 'R': {
    if (value.empty()) return true;
    if (value.size() < 3 || value[0] != '0' || (value[1] != 'x' && value[1] != 'X'))
      return false;
    auto &field = token.front() == 'C' ? event.code_address :
                  token.front() == 'B' ? event.code_image_base : event.code_rva;
    if (field) return false;
    field = parse_trace_u64(value, 16);
    return field.has_value();
  }
  }
  return true; // Unknown v1 extensions are forward-compatible.
}

inline constexpr uint32_t max_trace_access_bytes = 1024 * 1024;

// Zero address width denotes the permissive v1 format. V2 validates the
// mandatory location, thread, extent and portable extensions as it decodes.
inline std::optional<TraceEvent> parse_trace_event(std::string_view input,
                                                  unsigned address_width = 0) {
  auto next = [&]() -> std::string_view {
    const auto space = [](char c) { return c == ' ' || (c >= '\t' && c <= '\r'); };
    while (!input.empty() && space(input.front())) input.remove_prefix(1);
    size_t n = 0;
    while (n < input.size() && !space(input[n])) ++n;
    const auto token = input.substr(0, n);
    input.remove_prefix(n);
    return token;
  };

  const auto tag = next();
  if (tag.empty()) return std::nullopt;
  const bool hint = tag.size() == 2 && tag[0] == 'P' && tag[1] >= '0' && tag[1] <= '3';
  if (address_width && tag.size() != 1 && !hint) return std::nullopt;
  TraceEvent event;
  switch (tag.front()) {
  case 'L': case 'l': case 'R': case 'r': break;
  case 'S': case 's': event.is_write = true; break;
  case 'I': case 'i': event.is_icache = true; break;
  case 'P':
    event.is_prefetch = true;
    if (hint) event.prefetch_hint = tag[1] - '0';
    break;
  case 'V': event.is_vector = true; break;
  case 'U': event.is_vector = event.is_write = true; break;
  case 'A': event.is_atomic = true; break;
  case 'X': event.is_atomic = event.is_rmw = event.is_write = true; break;
  case 'C': event.is_atomic = event.is_cmpxchg = true; break;
  case 'Z': event.is_memset = event.is_write = true; break;
  case 'M': event.is_memcpy = event.is_write = true; break;
  case 'O': event.is_memmove = event.is_write = true; break;
  case 'B': event.is_branch = true; break;
  default: return std::nullopt;
  }

  // V1 formatted extraction allowed a leading plus on addresses and sizes.
  auto number = [&] {
    auto token = next();
    if (!address_width && !token.empty() && token.front() == '+') token.remove_prefix(1);
    return token;
  };
  const auto address = parse_trace_u64(number(), 16);
  if (!address) return std::nullopt;
  event.address = *address;
  if (event.is_memcpy || event.is_memmove) {
    const auto source = parse_trace_u64(number(), 16);
    if (!source) return std::nullopt;
    event.src_address = *source;
  }
  const auto size = parse_trace_u32(number());
  if (!size) return std::nullopt;
  event.size = *size;
  if (event.is_branch) {
    event.branch_id = event.address;
    event.branch_taken = event.size != 0;
  }
  if (address_width) {
    if (event.is_branch ? *size > 1 : (*size == 0 || *size > max_trace_access_bytes))
      return std::nullopt;
    const uint64_t maximum = address_width == 32 ? UINT32_MAX : UINT64_MAX;
    const uint64_t last_start = maximum - (event.is_branch ? 0 : *size - 1);
    if (event.address > last_start || event.src_address > last_start) return std::nullopt;
  }

  const auto location = next();
  const auto colon = location.rfind(':'); // Preserve Windows drive prefixes.
  if (address_width && (colon == 0 || colon == location.npos)) return std::nullopt;
  event.file = location.substr(0, colon);
  if (colon != location.npos) {
    const auto line = parse_trace_u32(location.substr(colon + 1));
    if (!line) return std::nullopt;
    event.line = *line;
  }
  if (address_width) {
    auto thread = next();
    if (thread.size() < 2 || thread.front() != 'T' || !parse_trace_extension(thread, event))
      return std::nullopt;
  }
  for (auto token = next(); !token.empty(); token = next()) {
    if (address_width && token.front() != 'K' && token.front() != 'D') return std::nullopt;
    if (!parse_trace_extension(token, event)) return std::nullopt;
    if (address_width && token.front() == 'K' &&
        (token.size() == 1 || event.code_site_id.value_or(0) == 0)) return std::nullopt;
  }
  return event;
}
