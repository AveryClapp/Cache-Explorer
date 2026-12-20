// Offline counterfactual replay. Never mixed into the primary cycle estimate.
#include "include/CacheLevel.hpp"
#include "include/MemoryAccess.hpp"
#include "include/TraceParser.hpp"
#include <algorithm>
#include <charconv>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace {
unsigned number(std::string_view text, unsigned max) {
  unsigned value = 0;
  auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
  if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size() || !value || value > max)
    throw std::invalid_argument("numeric option out of range");
  return value;
}

struct Options {
  std::string layout = "PE,PE";
  unsigned local = 180, remote = 300, buffers = 0;
  bool speculative = false;
  bool interleave = false;
  unsigned elapsed_ns = 0, p_pj = 0, e_pj = 0;
  explicit Options(int argc, char **argv) {
    for (int i = 1; i < argc; ++i) {
      const std::string option = argv[i];
      if (option == "--speculative-prefetches") speculative = true;
      else if (option == "--interleave") interleave = true;
      else if (i + 1 >= argc) throw std::invalid_argument("expected option value");
      else if (option == "--elapsed-ns") elapsed_ns = number(argv[++i], 4000000000u);
      else if (option == "--p-pj") p_pj = number(argv[++i], 1000000);
      else if (option == "--e-pj") e_pj = number(argv[++i], 1000000);
      else if (option == "--layout") layout = argv[++i];
      else if (option == "--local") local = number(argv[++i], 100000);
      else if (option == "--remote") remote = number(argv[++i], 100000);
      else if (option == "--combine-stores") buffers = number(argv[++i], 8);
      else throw std::invalid_argument("unknown option");
    }
    if ((p_pj == 0) != (e_pj == 0))
      throw std::invalid_argument("specify both per-access energy assumptions");
    if (layout.empty() || layout.size() > 63 || layout.front() == ',' || layout.back() == ',' ||
        layout.find(",,") != std::string::npos || layout.find_first_not_of("PE,") != std::string::npos ||
        layout.size() - std::count(layout.begin(), layout.end(), ',') > 32)
      throw std::invalid_argument("expected 1–32 P or E cores with commas between sockets");
  }
};

class WriteCombiningBuffer {
  struct Buffer { uint64_t base, mask; };
  std::vector<Buffer> pending;
  uint32_t owner = 0;

public:
  uint64_t fragments = 0, flushes = 0, full = 0;

  void combine(uint32_t thread, uint64_t base, unsigned offset, unsigned size, unsigned limit) {
    // Round-robin assignment can put multiple threads on one core.
    if (thread != owner) flush();
    owner = thread;
    ++fragments;
    auto it = std::find_if(pending.begin(), pending.end(), [base](const auto &b) { return b.base == base; });
    if (it == pending.end()) {
      if (pending.size() == limit) {
        ++flushes;
        pending.erase(pending.begin());
      }
      pending.push_back({base, 0});
      it = pending.end() - 1;
    }
    it->mask |= size == 64 ? UINT64_MAX : ((uint64_t(1) << size) - 1) << offset;
    if (it->mask == UINT64_MAX) {
      ++full;
      ++flushes;
      pending.erase(it);
    }
  }

  void flush() {
    flushes += pending.size();
    pending.clear();
  }

  void flush_line(uint64_t address) {
    auto it = std::find_if(pending.begin(), pending.end(), [address](const auto &b) { return b.base == address; });
    if (it != pending.end()) {
      ++flushes;
      pending.erase(it);
    }
  }
};

struct Core {
  unsigned socket;
  char kind;
  CacheLevel l1;
  std::unordered_set<uint64_t> outstanding;
  uint64_t accesses = 0, misses = 0, remote = 0, service = 0;
  uint64_t issued = 0, useful = 0, unused = 0, displaced = 0;
  WriteCombiningBuffer stores;

  Core(unsigned s, char type)
      : socket(s), kind(type), l1(CacheConfig{type == 'P' ? 32u : 16u, 8, 64, EvictionPolicy::LRU}) {
    l1.set_track_3c_misses(false);
  }

  void discard(uint64_t address) {
    unused += outstanding.erase(address);
    l1.invalidate(address);
  }
};

struct Socket {
  uint64_t local = 0, remote = 0;
};

class Study {
  const Options &opt;
  std::vector<Core> cores;
  std::vector<Socket> sockets;
  std::map<uint32_t, size_t> placement;
  std::unordered_map<uint64_t, unsigned> page_home;
  uint64_t lines = 0;

  Core &core_for(uint32_t thread) {
    auto [entry, inserted] = placement.try_emplace(thread, placement.size() % cores.size());
    if (inserted && placement.size() > 65536) throw std::length_error("too many threads");
    return cores[entry->second];
  }

  unsigned page_owner(uint64_t address, unsigned socket) {
    const auto page = address >> 12;
    const unsigned initial = opt.interleave ? page % sockets.size() : socket;
    auto home = page_home.try_emplace(page, initial).first;
    if (page_home.size() > 262144) throw std::length_error("too many pages");
    return home->second;
  }

public:
  explicit Study(const Options &options) : opt(options), sockets(1) {
    for (auto ch : opt.layout) {
      if (ch == ',') sockets.emplace_back();
      else cores.emplace_back(static_cast<unsigned>(sockets.size()-1), ch);
    }
  }

  void observe(const TraceEvent &event) {
    if (event.is_branch || event.is_icache) return;
    if (event.is_cmpxchg) throw std::invalid_argument("compare-exchange outcome is absent from this trace");
    auto &core = core_for(event.thread_id);
    if (event.is_prefetch && !opt.speculative) return;
    auto access = [&](uint64_t address, bool write) {
      // The trace size is a hint for prefetch records, not a demand byte range.
      MemoryAccess range{address, event.is_prefetch ? 1u : event.size, write};
      visit_cache_lines(range, 64, [&](const auto &part) {
        if (++lines > 2000000) throw std::length_error("too many line accesses");
        const auto base = part.line_address;
        if (event.is_prefetch) {
          if (!core.l1.is_present(base)) {
            auto fill = core.l1.install(base);
            if (fill.had_eviction && !core.outstanding.erase(fill.evicted_address)) ++core.displaced;
            else if (fill.had_eviction) ++core.unused;
            ++core.issued;
            core.outstanding.insert(base);
          }
          return;
        }
        // Peer demand makes pending bytes visible before a later store can combine.
        if (opt.buffers) for (auto &other : cores) if (&other != &core) other.stores.flush_line(base);
        const bool atomic = event.is_atomic || event.is_rmw;
        if (opt.buffers && write && !atomic) {
          const auto offset = unsigned(part.access_address - base);
          const auto bytes = std::min<uint64_t>(64-offset, range.end_address()-part.access_address+1);
          core.stores.combine(event.thread_id, base, offset, static_cast<unsigned>(bytes), opt.buffers);
        } else if (opt.buffers) core.stores.flush();
        if (write) for (auto &other : cores) if (&other != &core) other.discard(base);
        const auto home = page_owner(base, core.socket);
        ++core.accesses;
        auto info = core.l1.access(base, write);
        if (info.had_eviction) core.unused += core.outstanding.erase(info.evicted_address);
        if (info.result == AccessResult::Hit) {
          core.useful += core.outstanding.erase(base);
          return;
        }
        ++core.misses;
        if (home == core.socket) {
          ++sockets[home].local;
          core.service += opt.local;
        } else {
          ++core.remote;
          ++sockets[home].remote;
          core.service += opt.remote;
        }
      });
    };
    if (event.is_memcpy || event.is_memmove) access(event.src_address, false);
    access(event.address, event.is_write || event.is_memcpy || event.is_memset || event.is_memmove);
  }

  void report(bool matched_end, bool unsampled) {
    if (!lines) throw std::invalid_argument("expected data accesses or explicit fills");
    std::cout << "{\"experimental\":true,\"model\":\"private L1 to memory\","
              << "\"pagePolicy\":\"" << (opt.interleave ? "interleaved" : "first-touch") << "\","
              << "\"completeTrailer\":" << (matched_end ? "true" : "false")
              << ",\"samplingCoverage\":\"" << (unsampled ? "unsampled" : "unknown") << "\""
              << ",\"localLatency\":" << opt.local << ",\"remoteLatency\":" << opt.remote
              << ",\"combineEntries\":" << opt.buffers
              << ",\"speculativePrefetches\":" << (opt.speculative ? "true" : "false")
              << ",\"cores\":[";
    for (auto &c : cores) {
      auto &stores = c.stores;
      stores.flush();
      const auto merged = stores.fragments - stores.flushes;
      if (&c != cores.data()) std::cout << ',';
      std::cout << "{\"kind\":\"" << c.kind << "\",\"socket\":" << c.socket
                << ",\"accesses\":" << c.accesses << ",\"misses\":" << c.misses
                << ",\"remoteFills\":" << c.remote << ",\"summedServiceCycles\":" << c.service
                << ",\"speculativeFills\":" << c.issued << ",\"useful\":" << c.useful
                << ",\"unused\":" << c.unused << ",\"pending\":" << c.outstanding.size()
                << ",\"displacedDemandLines\":" << c.displaced << ",\"storeFragments\":" << stores.fragments
                << ",\"flushes\":" << stores.flushes << ",\"fullLines\":" << stores.full
                << ",\"mergedFragments\":" << merged;
      if (stores.fragments) {
        std::cout << ",\"coalescingFraction\":" << double(merged) / stores.fragments
                  << ",\"estimatedTransferBytesSaved\":" << merged * 64;
      }
      std::cout << '}';
    }
    std::cout << "],\"coreTypes\":[";
    for (char kind : {'P', 'E'}) {
      uint64_t accesses = 0, misses = 0, count = 0;
      for (const auto &c : cores) if (c.kind == kind) {
        ++count;
        accesses += c.accesses;
        misses += c.misses;
      }
      if (kind == 'E') std::cout << ',';
      std::cout << "{\"kind\":\"" << kind << "\",\"cores\":" << count
                << ",\"accesses\":" << accesses << ",\"misses\":" << misses;
      if (opt.p_pj) {
        const auto cost = kind == 'P' ? opt.p_pj : opt.e_pj;
        std::cout << ",\"assumedPjPerAccess\":" << cost << ",\"accessEnergyPj\":" << accesses * cost;
        if (opt.elapsed_ns && matched_end && unsampled) std::cout << ",\"accessPowerMw\":" << double(accesses * cost) / opt.elapsed_ns;
      }
      std::cout << '}';
    }
    std::cout << "],\"sockets\":[";
    for (const auto &s : sockets) {
      if (&s != sockets.data()) std::cout << ',';
      std::cout << "{\"localBytes\":" << s.local*64 << ",\"crossSocketBytes\":" << s.remote*64;
      if (opt.elapsed_ns && matched_end && unsampled) std::cout << ",\"intervalNs\":" << opt.elapsed_ns << ",\"demandGBps\":"
                                    << (s.local + s.remote) * 64.0 / opt.elapsed_ns;
      std::cout << '}';
    }
    std::cout << "],\"threads\":[";
    for (const auto &pair : placement) {
      if (pair.first != placement.begin()->first) std::cout << ',';
      std::cout << "{\"id\":" << pair.first << ",\"core\":" << pair.second << '}';
    }
    std::cout << "]}\n";
  }
};
}

int main(int argc, char **argv) {
  try {
    Options options(argc, argv);
    Study study(options);
    TraceParser parser;
    unsigned count = 0;
    while (auto row = parser.next(std::cin)) {
      if (row->kind == TraceLineKind::Error) throw std::invalid_argument(row->error);
      if (!row->event) continue;
      if (++count > 2000000) throw std::length_error("too many events");
      study.observe(*row->event);
    }
    const auto &end = parser.manifest().end;
    if (!count || (end && (end->events_emitted != count || end->events_observed != count)) ||
        (parser.manifest().capture && (parser.manifest().capture->truncated || parser.manifest().capture->sample_rate != 1)))
      throw std::invalid_argument("expected a nonempty, untruncated trace");
    study.report(end.has_value(), parser.manifest().capture.has_value());
  } catch (const std::exception &e) {
    std::cerr << "Error: " << e.what() << '\n';
    return 2;
  }
}
