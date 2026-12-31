#pragma once

#include "ArgParser.hpp"
#include "TraceParser.hpp"
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <iostream>
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif

inline void validate_batch_record(const TraceLineResult &line, const SimulatorOptions &opts,
                                  size_t &count, size_t limit) {
  if (line.kind == TraceLineKind::Error) throw std::invalid_argument(line.error);
  if (!line.event) return;
  if (++count > limit)
    throw std::length_error("trace exceeds the " + std::to_string(limit) + " event safety limit");
  if (line.event->is_branch && !line.event->branch_backward && opts.cache_config.branch_predictor == "btfnt")
    throw std::invalid_argument("BTFNT requires D0/D1 machine-target direction on every branch event. LLVM source traces do not supply it.");
}

// Amortize input overhead without waiting for a full block on an open pipe.
// A malformed record must fail even if its producer is still running.
class BatchInput final : public std::streambuf {
  char bytes[64 * 1024];
  std::istream input{this};
  std::istream *file;
  std::string fragment;

public:
  explicit BatchInput(std::istream *file = nullptr) : file(file) {}

  // Dedicated paired captures reject oversized lines. Views remain valid
  // until the next read on this input, including records split across blocks.
  std::optional<std::string_view> record() {
    fragment.clear();
    while (sgetc() != traits_type::eof()) {
      const auto end = static_cast<const char *>(std::memchr(gptr(), '\n', egptr() - gptr()));
      std::string_view part(gptr(), (end ? end : egptr()) - gptr());
      if (fragment.size() + part.size() > TraceParser::kMaxLineBytes)
        throw std::length_error("Paired trace record exceeds line limit");
      gbump(static_cast<int>(part.size()) + (end != nullptr));
      if (end && fragment.empty()) return part;
      fragment.append(part);
      if (end) return fragment;
    }
    if (fragment.empty()) return std::nullopt;
    return fragment;
  }

  // Most records fit in one block. Only split records and the unterminated
  // final line need the parser's bounded copying reader.
  std::optional<TraceLineResult> next(TraceParser &parser) {
    if (sgetc() == traits_type::eof()) return std::nullopt;
    auto end = static_cast<const char *>(std::memchr(gptr(), '\n', egptr() - gptr()));
    if (!end) return parser.next(input);
    std::string_view line(gptr(), end - gptr());
    gbump(static_cast<int>(line.size() + 1));
    return parser.parse_line(line);
  }

private:
  int_type underflow() override {
    if (file) {
      file->read(bytes, sizeof(bytes));
      if (file->bad()) throw std::ios_base::failure("paired trace input failed");
      if (!file->gcount()) return traits_type::eof();
      setg(bytes, bytes, bytes + file->gcount());
      return traits_type::to_int_type(*bytes);
    }
    for (;;) {
#ifdef _WIN32
      const auto n = _read(_fileno(stdin), bytes, sizeof bytes);
#else
      const auto n = ::read(STDIN_FILENO, bytes, sizeof bytes);
#endif
      if (n < 0 && errno == EINTR) continue;
      if (n < 0) throw std::ios_base::failure("trace input failed");
      if (!n) return traits_type::eof();
      setg(bytes, bytes, bytes + n);
      return traits_type::to_int_type(*bytes);
    }
  }
};
