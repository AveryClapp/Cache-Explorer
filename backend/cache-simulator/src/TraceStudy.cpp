// Offline counterfactual replay. Never mixed into the primary cycle estimate.
#include "include/CacheLevel.hpp"
#include "include/BranchPredictor.hpp"
#include "include/MemoryAccess.hpp"
#include "include/TraceParser.hpp"
#include <algorithm>
#include <charconv>
#include <iostream>
#include <iomanip>
#include <limits>
#include <map>
#include <tuple>
#include <optional>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace {
unsigned number(std::string_view text, unsigned max, unsigned min = 1) {
  unsigned value = 0;
  auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
  if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size() || value < min || value > max)
    throw std::invalid_argument("numeric option out of range");
  return value;
}

struct Options {
  unsigned p_kib = 0, e_kib = 0, p_l2 = 0, e_l2 = 0, shared_l3 = 0;
  bool hybrid = false;
  std::vector<std::pair<unsigned, unsigned>> boundaries;
  std::string layout;
  unsigned local = 180, remote = 300, buffers = 0;
  bool speculative = false, wrong_path = false;
  bool interleave = false, learn = false;
  std::string scheduler = "round-robin";
  unsigned peak_mbps = 0;
  std::map<uint32_t, unsigned> pins;
  // One-based event -> destination core for the thread issuing that event.
  std::map<unsigned, unsigned> moves;
  std::string policy = "bimodal-2bit";
  unsigned window = 0;
  unsigned elapsed_ns = 0, p_pj = 0, e_pj = 0;
  explicit Options(int argc, char **argv) {
    for (int i = 1; i < argc; ++i) {
      const std::string option = argv[i];
      if (option == "--speculative-prefetches") speculative = true;
      else if (option == "--wrong-path-prefetches") speculative = wrong_path = true;
      else if (option == "--learn-wrong-path") speculative = wrong_path = learn = true;
      else if (option == "--interleave") interleave = true;
      else if (option == "--hybrid") hybrid = true;
      else if (i + 1 >= argc) throw std::invalid_argument("expected option value");
      else if (option == "--p-l1-kib" || option == "--e-l1-kib") {
        const auto size = number(argv[++i], 256);
        if (size != 48 && (size & (size - 1))) throw std::invalid_argument("unsupported L1 geometry");
        (option == "--p-l1-kib" ? p_kib : e_kib) = size;
      }
      else if (option == "--p-l2-kib") p_l2 = number(argv[++i], 4096);
      else if (option == "--e-l2-kib") e_l2 = number(argv[++i], 4096);
      else if (option == "--l3-kib") shared_l3 = number(argv[++i], 65536);
      else if (option == "--time-point") {
        const std::string_view point = argv[++i];
        const auto sep = point.find(':');
        if (sep == point.npos || boundaries.size() >= 1024) throw std::invalid_argument("expected up to 1024 event:ns boundaries");
        const auto event = number(point.substr(0, sep), 2000000);
        const auto ns = number(point.substr(sep+1), 4000000000u);
        if (!boundaries.empty() && (event <= boundaries.back().first || ns <= boundaries.back().second))
          throw std::invalid_argument("time points must increase");
        boundaries.emplace_back(event, ns);
      }
      else if (option == "--scheduler") scheduler = argv[++i];
      else if (option == "--peak-mbps") peak_mbps = number(argv[++i], 1000000000);
      else if (option == "--predictor") policy = argv[++i];
      else if (option == "--window") window = number(argv[++i], 2000000);
      else if (option == "--pin" || option == "--move") {
        const std::string_view pair = argv[++i];
        const auto colon = pair.find(':');
        const bool pin = option == "--pin";
        auto &targets = pin ? pins : moves;
        if (colon == pair.npos || !targets.emplace(number(pair.substr(0, colon), pin ? UINT32_MAX : 2000000, pin ? 0 : 1),
                                                  number(pair.substr(colon + 1), 31, 0)).second)
          throw std::invalid_argument("expected unique thread:core or event:core pairs");
      }
      else if (option == "--elapsed-ns") elapsed_ns = number(argv[++i], 4000000000u);
      else if (option == "--p-pj") p_pj = number(argv[++i], 1000000);
      else if (option == "--e-pj") e_pj = number(argv[++i], 1000000);
      else if (option == "--layout") {
        layout = argv[++i];
        if (layout.empty()) throw std::invalid_argument("empty layout");
      }
      else if (option == "--local") local = number(argv[++i], 100000);
      else if (option == "--remote") remote = number(argv[++i], 100000);
      else if (option == "--combine-stores") buffers = number(argv[++i], 8);
      else throw std::invalid_argument("unknown option");
    }
    if (scheduler != "round-robin" && scheduler != "performance" && scheduler != "efficiency")
      throw std::invalid_argument("unknown scheduler");
    if (learn && window > 32) throw std::invalid_argument("learned speculation is limited to 32 loads per edge");
    if (learn && !window) window = 1;
    if (!boundaries.empty()) {
      if (elapsed_ns && elapsed_ns != boundaries.back().second)
        throw std::invalid_argument("elapsed time must match the last time point");
      elapsed_ns = boundaries.back().second;
    }
    if (!p_kib) p_kib = hybrid ? 48 : 32;
    if (!e_kib) e_kib = hybrid ? 32 : 16;
    if (layout.empty()) layout = hybrid ? "PE" : "PE,PE";
    if (hybrid) {
      if (!p_l2) p_l2 = 1280;
      if (!e_l2) e_l2 = 2048;
      if (!shared_l3) shared_l3 = 30720;
    }
    if ((p_l2 || e_l2 || shared_l3) && (!hybrid || layout.find(',') != layout.npos))
      throw std::invalid_argument("L2/L3 require --hybrid with a single socket --layout");
    auto power_or = [](unsigned size, unsigned extra) { return size == extra || !(size & (size - 1)); };
    if (!power_or(p_l2, 1280) || !power_or(e_l2, 1280) || !power_or(shared_l3, 30720))
      throw std::invalid_argument("unsupported L2/L3 geometry");
    if (peak_mbps && !elapsed_ns) throw std::invalid_argument("peak MB/s requires --elapsed-ns");
    if ((p_pj == 0) != (e_pj == 0))
      throw std::invalid_argument("specify both per-access energy assumptions");
    if (layout.empty() || layout.size() > 63 || layout.front() == ',' || layout.back() == ',' ||
        layout.find(",,") != std::string::npos || layout.find_first_not_of("PE,") != std::string::npos ||
        layout.size() - std::count(layout.begin(), layout.end(), ',') > 32)
      throw std::invalid_argument("expected 1–32 P or E cores with commas between sockets");
    if (!wrong_path && (window || policy != "bimodal-2bit"))
      throw std::invalid_argument("predictor options require --wrong-path-prefetches");
    for (const auto *targets : {&pins, &moves})
      for (const auto &[id, core] : *targets)
        if (core >= layout.size() - std::count(layout.begin(), layout.end(), ','))
          throw std::invalid_argument("core absent from layout");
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
  unsigned socket, assigned = 0;
  char kind;
  CacheLevel l1;
  std::optional<CacheLevel> demand_only, l2;
  uint64_t l2_hits = 0, l3_hits = 0, memory_fills = 0, speculative_memory = 0;
  uint64_t read_bytes() const { return (memory_fills + speculative_memory) * 64; }
  uint64_t write_bytes() const { return (dirty_evictions + peer_writebacks) * 64; }
  uint64_t saved_misses = 0, added_misses = 0;
  std::unordered_set<uint64_t> outstanding;
  uint64_t accesses = 0, misses = 0, remote = 0, service = 0;
  uint64_t issued = 0, useful = 0, unused = 0, displaced = 0;
  uint64_t dirty_evictions = 0, peer_writebacks = 0, store_misses = 0;
  WriteCombiningBuffer stores;

  static CacheConfig geometry(char type, const Options &opt) {
    const auto size = type == 'P' ? opt.p_kib : opt.e_kib;
    return CacheConfig::data(size, size == 48 ? 12 : 8, EvictionPolicy::LRU);
  }

  Core(unsigned s, char type, const Options &opt)
      : socket(s), kind(type), l1(geometry(type, opt)) {
    l1.set_track_3c_misses(false);
    if (opt.hybrid) {
      const auto size = kind == 'P' ? opt.p_l2 : opt.e_l2;
      l2.emplace(CacheConfig::data(size, size == 1280 ? 10 : 8, EvictionPolicy::LRU));
      l2->set_track_3c_misses(false);
    }
    if (opt.speculative) {
      demand_only.emplace(geometry(type, opt));
      demand_only->set_track_3c_misses(false);
    }
  }

  void discard(uint64_t address) {
    unused += outstanding.erase(address);
    l1.invalidate(address);
    if (l2) l2->invalidate(address);
    if (demand_only) demand_only->invalidate(address);
  }
};

struct Socket {
  uint64_t local = 0, remote = 0;
};

class Study {
  const Options &opt;
  std::vector<Core> cores;
  std::optional<CacheLevel> shared;
  struct Sample { unsigned event, ns; uint64_t bytes; };
  std::vector<Sample> samples;
  // Once used, a core remains a possible owner even after migration.
  // Construction finishes before observation, so addresses stay stable.
  std::vector<Core *> owners;
  uint32_t visited = 0;
  std::vector<Socket> sockets;
  // A trace thread's immediately following candidate fills belong to its branch.
  BranchPredictor predictor;
  using Edge = std::tuple<uint32_t, uint64_t, bool>;
  // Learn only from prior loads. Stop admitting new edges at the budget.
  std::map<Edge, std::vector<uint64_t>> successor;
  uint64_t inferred = 0, skipped = 0;
  struct Thread {
    std::optional<Edge> training;
    unsigned trained = 0;
    std::optional<unsigned> core, remaining;
    unsigned initial = 0;
  };
  struct Migration { unsigned event, thread, destination; };
  std::map<uint32_t, Thread> threads;
  std::vector<Migration> migrations;
  unsigned placed = 0;
  std::unordered_map<uint64_t, unsigned> page_home;
  uint64_t lines = 0;

  unsigned next_core() const {
    if (opt.scheduler == "round-robin") return placed % cores.size();
    const char preferred = opt.scheduler == "performance" ? 'P' : 'E';
    auto rank = [preferred](const Core &c) { return std::pair{c.assigned, c.kind != preferred}; };
    return std::min_element(cores.begin(), cores.end(), [&](const Core &a, const Core &b) {
      return rank(a) < rank(b);
    }) - cores.begin();
  }

  Core &core_for(uint32_t id, Thread &thread) {
    if (!thread.core) {
      const auto pin = opt.pins.find(id);
      thread.initial = pin == opt.pins.end() ? next_core() : pin->second;
      ++cores[thread.initial].assigned;
      thread.core = thread.initial;
      ++placed;
    }
    return cores[*thread.core];
  }

  unsigned page_owner(uint64_t address, unsigned socket) {
    const auto page = address >> 12;
    const unsigned initial = opt.interleave ? page % sockets.size() : socket;
    auto home = page_home.try_emplace(page, initial).first;
    if (page_home.size() > 262144) throw std::length_error("too many pages");
    return home->second;
  }

public:
  explicit Study(const Options &options) : opt(options), sockets(1), predictor(1024, opt.policy) {
    if (opt.hybrid) {
      shared.emplace(CacheConfig::data(opt.shared_l3, opt.shared_l3 == 30720 ? 15 : 16, EvictionPolicy::LRU));
      shared->set_track_3c_misses(false);
    }
    for (auto ch : opt.layout) {
      if (ch == ',') sockets.emplace_back();
      else cores.emplace_back(static_cast<unsigned>(sockets.size()-1), ch, opt);
    }
  }

  void observe(const TraceEvent &event, unsigned sequence) {
    if (!event.size && !event.is_branch && !event.is_prefetch) return;
    auto &thread = threads[event.thread_id];
    if (threads.size() > 65536) throw std::length_error("too many threads");
    if (auto move = opt.moves.find(sequence); move != opt.moves.end()) {
      if (!thread.core || thread.core == move->second)
        throw std::invalid_argument("move requires a previously placed thread and a different core");
      cores[*thread.core].stores.flush();
      // Preserve the branch association but squash pending speculation.
      if (thread.remaining) thread.remaining = 0;
      thread.training.reset();
      --cores[*thread.core].assigned;
      ++cores[move->second].assigned;
      thread.core = move->second;
      migrations.push_back({sequence, event.thread_id, move->second});
    }
    if (event.is_icache) return;
    if (opt.wrong_path) {
      if (event.is_branch) {
        if (event.size > 1) throw std::invalid_argument("branch outcome must be zero or one");
        const bool wrong = predictor.predict_and_update(event.branch_id, event.branch_taken, event.branch_backward);
        if (opt.learn) {
          thread.training.emplace(event.thread_id, event.branch_id, event.branch_taken);
          thread.trained = 0;
          if (auto it = successor.find(*thread.training); it != successor.end()) it->second.clear();
          if (wrong && thread.core) {
            auto prior = successor.find({event.thread_id, event.branch_id, !event.branch_taken});
            if (prior != successor.end()) for (auto address : prior->second) {
              TraceEvent candidate;
              candidate.address = address;
              candidate.is_prefetch = true;
              visit(candidate, cores[*thread.core]);
              ++inferred;
            }
          }
          return;
        }
        thread.remaining = wrong ? (opt.window ? opt.window : 2000000) : 0;
        return;
      }
      if (thread.training) {
        if (!event.is_write && !event.is_atomic && !event.is_prefetch && !event.is_memset && !event.is_memcpy &&
            !event.is_memmove && !event.is_rmw && !event.is_cmpxchg) {
          if (successor.size() < 4096 || successor.count(*thread.training)) {
            auto &loads = successor[*thread.training];
            loads.push_back(event.address);
          } else ++skipped;
          if (++thread.trained == opt.window) thread.training.reset();
        } else thread.training.reset();
      }
      if (event.is_prefetch) {
        if (opt.learn) throw std::invalid_argument("learned candidates require a trace without hints");
        if (!thread.remaining) throw std::invalid_argument("candidate fill requires a preceding branch");
        // Keep thread placement identical regardless of branch outcome.
        if (!*thread.remaining) { core_for(event.thread_id, thread); return; }
        --*thread.remaining;
      } else thread.remaining.reset();
    }
    if (event.is_branch) return;
    if (event.is_cmpxchg) throw std::invalid_argument("compare-exchange outcome is absent from this trace");
    auto &core = core_for(event.thread_id, thread);
    if (event.is_prefetch && !opt.speculative) return;
    visit(event, core);
  }

private:
  // The lower caches are non-inclusive clean backing tags. A dirty L1
  // eviction drains to memory. Peer publication precedes every backing read.
  bool from_memory(Core &core, uint64_t base, bool speculative) {
    if (!shared) return true;
    if (core.l2->access(base, false).result == AccessResult::Hit) {
      if (!speculative) ++core.l2_hits;
      return false;
    }
    if (shared->access(base, false).result == AccessResult::Hit) {
      if (!speculative) ++core.l3_hits;
      return false;
    }
    return true;
  }

  void visit(const TraceEvent &event, Core &core) {
    const auto bit = uint32_t{1} << (&core - cores.data());
    if (!(visited & bit)) {
      visited |= bit;
      owners.push_back(&core);
    }
    auto access = [&](uint64_t address, bool write) {
      // The trace size is a hint for prefetch records, not a demand byte range.
      MemoryAccess range{address, event.is_prefetch ? 1u : event.size, write};
      visit_cache_lines(range, 64, [&](const auto &part) {
        if (++lines > 2000000) throw std::length_error("too many line accesses");
        const auto base = part.line_address;
        // This model has no direct peer path. A dirty owner writes back
        // once before a peer can obtain the line from its home.
        auto publish = [&](Core &other) {
          bool dirty;
          other.l1.get_line_for_writeback(base, dirty);
          other.peer_writebacks += dirty;
        };
        if (event.is_prefetch) {
          if (!core.l1.is_present(base)) {
            for (auto *other : owners) if (other != &core) publish(*other);
            core.speculative_memory += from_memory(core, base, true);
            auto fill = core.l1.install(base);
            core.dirty_evictions += fill.had_eviction && fill.was_dirty;
            if (fill.had_eviction && !core.outstanding.erase(fill.evicted_address)) ++core.displaced;
            else if (fill.had_eviction) ++core.unused;
            ++core.issued;
            core.outstanding.insert(base);
          }
          return;
        }
        // Peer demand makes pending bytes visible before a later store can combine.
        if (opt.buffers) for (auto *other : owners) if (other != &core) other->stores.flush_line(base);
        const bool atomic = event.is_atomic || event.is_rmw;
        if (opt.buffers && write && !atomic) {
          const auto offset = unsigned(part.access_address - base);
          const auto bytes = std::min<uint64_t>(64-offset, range.end_address()-part.access_address+1);
          core.stores.combine(event.thread_id, base, offset, static_cast<unsigned>(bytes), opt.buffers);
        } else if (opt.buffers) core.stores.flush();
        const auto home = page_owner(base, core.socket);
        ++core.accesses;
        auto info = core.l1.access(base, write);
        if (write || info.result != AccessResult::Hit) {
          for (auto *other : owners) if (other != &core) {
            publish(*other);
            if (write) other->discard(base);
          }
        }
        if (core.demand_only) {
          const bool before = core.demand_only->access(base, write).result == AccessResult::Hit;
          const bool after = info.result == AccessResult::Hit;
          core.saved_misses += !before && after;
          core.added_misses += before && !after;
        }
        core.dirty_evictions += info.had_eviction && info.was_dirty;
        if (info.had_eviction) core.unused += core.outstanding.erase(info.evicted_address);
        if (info.result == AccessResult::Hit) {
          core.useful += core.outstanding.erase(base);
          return;
        }
        ++core.misses;
        core.store_misses += write;
        if (!from_memory(core, base, false)) return;
        ++core.memory_fills;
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

public:
  void sample(unsigned event) {
    if (samples.size() == opt.boundaries.size() || opt.boundaries[samples.size()].first != event) return;
    uint64_t bytes = 0;
    for (const auto &c : cores) bytes += c.read_bytes() + c.write_bytes();
    samples.push_back({event, opt.boundaries[samples.size()].second, bytes});
  }

  void report(bool matched_end, bool unsampled, unsigned events) {
    if (!opt.boundaries.empty() && (!matched_end || !unsampled || opt.boundaries.back().first != events))
      throw std::invalid_argument("time points require complete unsampled capture and a final event boundary");
    if (migrations.size() != opt.moves.size()) throw std::invalid_argument("move beyond end of trace");
    if (!lines) throw std::invalid_argument("expected data accesses or explicit fills");
    for (const auto &[tid, core] : opt.pins)
      if (!threads.count(tid) || !threads.at(tid).core) throw std::invalid_argument("pinned thread absent from trace");
    std::cout << "{\"experimental\":true,\"model\":\""
              << (shared ? "private L1 and L2, shared L3" : "private L1 to memory") << "\","
              << "\"pagePolicy\":\"" << (opt.interleave ? "interleaved" : "first-touch") << "\","
              << "\"completeTrailer\":" << (matched_end ? "true" : "false")
              << ",\"samplingCoverage\":\"" << (unsampled ? "unsampled" : "unknown") << "\""
              << ",\"localLatency\":" << opt.local << ",\"remoteLatency\":" << opt.remote
              << ",\"migrations\":" << migrations.size()
              << ",\"combineEntries\":" << opt.buffers
              << ",\"wrongPathOnly\":" << (opt.wrong_path ? "true" : "false")
              << ",\"speculativePrefetches\":" << (opt.speculative ? "true" : "false")
              << ",\"candidateWindow\":" << opt.window;
    if (shared) std::cout << ",\"sharedL3KiB\":" << opt.shared_l3;
    if (opt.wrong_path) std::cout << ",\"predictor\":\"" << opt.policy << "\",\"mispredictions\":" << predictor.stats().mispredictions;
    if (opt.learn) std::cout << ",\"inferredCandidates\":" << inferred << ",\"skippedTraining\":" << skipped;
    const bool timed = opt.elapsed_ns && matched_end && unsampled;
    uint64_t reads = 0, writes = 0;
    std::cout << ",\"scheduler\":\"" << opt.scheduler << "\",\"cores\":[";
    for (auto &c : cores) {
      auto &stores = c.stores;
      stores.flush();
      const auto merged = stores.fragments - stores.flushes;
      if (&c != cores.data()) std::cout << ',';
      std::cout << "{\"kind\":\"" << c.kind << "\",\"socket\":" << c.socket
                << ",\"l1KiB\":" << (c.kind == 'P' ? opt.p_kib : opt.e_kib)
                << ",\"accesses\":" << c.accesses << ",\"misses\":" << c.misses
                << ",\"remoteFills\":" << c.remote << ",\"summedServiceCycles\":" << c.service
                << ",\"loadFillBytes\":" << (c.misses - c.store_misses)*64 << ",\"storeFillBytes\":" << c.store_misses*64
                << ",\"memoryReadBytes\":" << c.read_bytes() << ",\"memoryWriteBytes\":" << c.write_bytes()
                << ",\"peerWritebackBytes\":" << c.peer_writebacks*64
                << ",\"speculativeBytes\":" << c.issued*64 << ",\"dirtyEvictionBytes\":" << c.dirty_evictions*64
                << ",\"speculativeFills\":" << c.issued << ",\"useful\":" << c.useful
                << ",\"unused\":" << c.unused << ",\"pending\":" << c.outstanding.size()
                << ",\"displacedDemandLines\":" << c.displaced << ",\"storeFragments\":" << stores.fragments
                << ",\"flushes\":" << stores.flushes << ",\"fullLines\":" << stores.full
                << ",\"mergedFragments\":" << merged;
      if (shared)
        std::cout << ",\"l2KiB\":" << c.l2->get_size_kb() << ",\"l2Hits\":" << c.l2_hits
                  << ",\"l3Hits\":" << c.l3_hits << ",\"memoryFills\":" << c.memory_fills
                  << ",\"speculativeMemoryFills\":" << c.speculative_memory;
      reads += c.read_bytes();
      writes += c.write_bytes();
      if (timed)
        std::cout << ",\"transferGBps\":" << double(c.read_bytes() + c.write_bytes()) / opt.elapsed_ns;
      if (stores.fragments) {
        std::cout << ",\"coalescingFraction\":" << double(merged) / stores.fragments
                  << ",\"estimatedTransferBytesSaved\":" << merged * 64;
      }
      if (c.demand_only) std::cout << ",\"savedDemandMisses\":" << c.saved_misses
                                   << ",\"addedDemandMisses\":" << c.added_misses;
      std::cout << '}';
    }
    std::cout << "],\"traffic\":{\"readBytes\":" << reads << ",\"writeBytes\":" << writes;
    if (writes) std::cout << ",\"readWriteRatio\":" << double(reads) / writes;
    if (timed) {
      const double gbps = double(reads + writes) / opt.elapsed_ns;
      std::cout << ",\"transferGBps\":" << gbps;
      if (opt.peak_mbps) {
        const double peak = opt.peak_mbps / 1000.0;
        std::cout << ",\"peakGBps\":" << peak << ",\"utilization\":" << gbps / peak;
      }
    }
    std::cout << '}';
    if (!samples.empty()) {
      Sample last{};
      double peak = 0;
      uint64_t busy_ns = 0;
      std::cout << ",\"trafficIntervals\":[";
      for (const auto &s : samples) {
        const auto duration = s.ns - last.ns;
        const double rate = double(s.bytes - last.bytes) / duration;
        peak = std::max(peak, rate);
        if (last.event) std::cout << ',';
        std::cout << "{\"throughEvent\":" << s.event << ",\"durationNs\":" << duration
                  << ",\"bytes\":" << s.bytes - last.bytes << ",\"transferGBps\":" << rate;
        if (opt.peak_mbps) {
          const auto utilization = rate * 1000 / opt.peak_mbps;
          // bytes / ns > 0.8 * MB/s / 1000. Keep exact equality out.
          if ((s.bytes - last.bytes) * 1250 > uint64_t(duration) * opt.peak_mbps) busy_ns += duration;
          std::cout << ",\"utilization\":" << utilization;
        }
        std::cout << '}';
        last = s;
      }
      std::cout << "],\"peakIntervalGBps\":" << peak;
      if (opt.peak_mbps) std::cout << ",\"above80TimeFraction\":" << double(busy_ns) / opt.elapsed_ns;
    }
    if (timed && opt.peak_mbps) {
      const auto capacity = uint64_t(opt.elapsed_ns) * opt.peak_mbps;
      std::cout << ",\"bandwidthPressure\":\"" << ((reads + writes) * 1000 > capacity ? "exceeds-assumption" :
          (reads + writes) * 1250 > capacity ? "sustained" : "below-threshold") << "\"";
    }
    std::cout << ",\"coreTypes\":[";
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
        if (timed) std::cout << ",\"accessPowerMw\":" << double(accesses * cost) / opt.elapsed_ns;
      }
      std::cout << '}';
    }
    std::cout << "],\"sockets\":[";
    for (const auto &s : sockets) {
      if (&s != sockets.data()) std::cout << ',';
      std::cout << "{\"localBytes\":" << s.local*64 << ",\"crossSocketBytes\":" << s.remote*64;
      if (timed) std::cout << ",\"intervalNs\":" << opt.elapsed_ns << ",\"demandGBps\":"
                                    << (s.local + s.remote) * 64.0 / opt.elapsed_ns;
      std::cout << '}';
    }
    std::cout << "],\"threads\":[";
    bool first = true;
    for (const auto &[id, state] : threads) {
      if (!state.core) continue;
      std::cout << (first ? "" : ",") << "{\"id\":" << id << ",\"initialCore\":" << state.initial
                << ",\"core\":" << *state.core << '}';
      first = false;
    }
    std::cout << "],\"migrationHistory\":[";
    for (const auto &move : migrations) {
      if (&move != migrations.data()) std::cout << ',';
      std::cout << "{\"event\":" << move.event << ",\"thread\":" << move.thread
                << ",\"core\":" << move.destination << '}';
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
      study.observe(*row->event, count);
      if (!options.boundaries.empty()) study.sample(count);
    }
    const auto &end = parser.manifest().end;
    const auto &capture = parser.manifest().capture;
    if (!count || (end && (end->events_emitted != count || end->events_observed != count)) ||
        (capture && (capture->truncated || capture->sample_rate != 1 ||
                     (capture->event_limit && count > capture->event_limit))))
      throw std::invalid_argument("expected a nonempty, untruncated trace");
    std::cout << std::setprecision(std::numeric_limits<double>::max_digits10);
    study.report(end.has_value(), capture.has_value(), count);
  } catch (const std::exception &e) {
    std::cerr << "Error: " << e.what() << '\n';
    return 2;
  }
}
