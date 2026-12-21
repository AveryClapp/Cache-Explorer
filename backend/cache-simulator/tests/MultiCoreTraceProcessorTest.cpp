#include "../include/MultiCoreTraceProcessor.hpp"
#include "../profiles/CacheConfig.hpp"
#include <cassert>
#include "../include/OptimizationSuggester.hpp"
#include <sstream>
#include "../include/JsonOutput.hpp"
#include <iostream>

CacheConfig make_test_l1_config() {
  return {.kb_size = 1, .associativity = 2, .line_size = 64,
          .policy = EvictionPolicy::LRU, .write_policy = WritePolicy::Back};
}

CacheConfig make_test_l2_config() {
  return {.kb_size = 4, .associativity = 4, .line_size = 64,
          .policy = EvictionPolicy::LRU, .write_policy = WritePolicy::Back};
}

CacheConfig make_test_l3_config() {
  return {.kb_size = 16, .associativity = 8, .line_size = 64,
          .policy = EvictionPolicy::LRU, .write_policy = WritePolicy::Back};
}

void test_false_sharing_preserves_byte_offsets() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(),
                                    make_test_l2_config(),
                                    make_test_l3_config());

  TraceEvent first;
  first.address = 0x1000;
  first.size = 4;
  first.is_write = true;
  first.thread_id = 1;
  first.file = "packed.c";
  first.line = 10;

  TraceEvent second = first;
  second.address = 0x1004;
  second.thread_id = 2;
  second.line = 11;

  processor.process(first);
  processor.process(second);

  auto stats = processor.get_stats();
  assert(stats.false_sharing_events == 1);

  auto reports = processor.get_false_sharing_reports();
  assert(reports.size() == 1);
  assert(reports[0].accesses.size() == 2);
  assert(reports[0].accesses[0].byte_offset != reports[0].accesses[1].byte_offset);

  std::cout << "[PASS] test_false_sharing_preserves_byte_offsets\n";
}

void test_suggestions_follow_evidence() {
  MultiCoreCacheSystem cache(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  auto stats = cache.get_stats();
  assert(OptimizationSuggester::analyze(cache, {}, stats).empty());
  assert(OptimizationSuggester::analyze({}, CacheStats{}, CacheStats{}).empty());
  stats.l1_per_core[0].misses = 1;
  stats.l1_per_core[1].hits = 99;
  assert(OptimizationSuggester::analyze(cache, {}, stats).empty());
  std::swap(stats.l1_per_core[1].hits, stats.l1_per_core[1].misses);
  assert(OptimizationSuggester::analyze(cache, {}, stats).front().type == "poor_locality");

  for (uint64_t base : {0x1000, 0x1040}) {
    cache.read(base, 1, "read.c", 1);
    cache.write(base + 63, 2, "update.c", 5);
  }
  const auto advice = OptimizationSuggester::analyze(cache, {}, cache.get_stats());
  assert(advice.size() >= 1 && advice.front().type == "false_sharing");
  assert(advice.front().location == "update.c:5");
  assert(advice.front().fix.find("64-byte lines") != std::string::npos);
  assert(advice.size() == 1 || advice[1].type != "false_sharing");
  std::ostringstream compact;
  JsonOutput::write_false_sharing_compact(compact, cache);
  assert(compact.str().find("0x1000") != std::string::npos);
  assert(compact.str().find("0x1040") != std::string::npos);
}

void test_sharing_examples_and_counts() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  processor.process(*parse_trace_event("P0 0x1004 64 hint.c:1 T1"));
  processor.process(*parse_trace_event("S 0x1004 4 write.c:2 T2"));
  assert(processor.get_stats().false_sharing_events == 0);
  assert(processor.get_stats().coherence_invalidations == 1);

  MultiCoreCacheSystem cache(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  cache.read(0, 1, "read.c", 1);
  cache.read(0, 2, "read.c", 2);
  cache.write(4, 2, "write.c", 3);
  std::ostringstream json;
  JsonOutput::write_false_sharing(json, cache);
  assert(json.str().find(R"("threadId": 2, "offset": 4, "isWrite": true, "file": "write.c", "line": 3, "count": 2)") != std::string::npos);

  for (int i = 0; i < 63; ++i) cache.read(64, 1, "init.c", 1);
  cache.read(64, 2, "init.c", 2);
  cache.write(68, 2, "overflow.c", 4);
  cache.read(72, 3, "read.c", 3);
  for (int i = 2; i < 5000; ++i) {
    cache.read(i * 64, 1);
    cache.write(i * 64 + 4, 2);
  }
  auto stats = cache.get_stats();
  assert(stats.false_sharing_events == 5000);
  unsigned sites = 0;
  bool overflow = false;
  for (const auto &s : OptimizationSuggester::analyze(cache, {}, stats)) {
    if (s.type == "false_sharing") ++sites;
    overflow |= s.location == "overflow.c:4";
  }
  assert(sites == 3 && overflow);
}

void test_same_offset_is_not_false_sharing() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(),
                                    make_test_l2_config(),
                                    make_test_l3_config());

  TraceEvent first;
  first.address = 0x2000;
  first.size = 4;
  first.is_write = true;
  first.thread_id = 1;

  TraceEvent second = first;
  second.thread_id = 2;

  processor.process(first);
  processor.process(second);

  auto stats = processor.get_stats();
  assert(stats.false_sharing_events == 0);

  std::cout << "[PASS] test_same_offset_is_not_false_sharing\n";
}

void test_false_sharing_history_is_sampled_and_counted() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(),
                                    make_test_l2_config(),
                                    make_test_l3_config());
  for (uint32_t i = 0; i < 1000; ++i) {
    TraceEvent event;
    event.address = 0x3000 + (i % 2) * 4;
    event.size = 4;
    event.is_write = true;
    event.thread_id = (i % 2) + 1;
    event.file = "threaded.c";
    event.line = i + 1;
    processor.process(event);
  }

  const auto reports = processor.get_false_sharing_reports();
  assert(reports.size() == 1);
  assert(reports[0].total_accesses == 1000);
  assert(reports[0].accesses.size() <= 64);
  std::cout << "[PASS] test_false_sharing_history_is_sampled_and_counted\n";
}

void test_sharing_after_initialization() {
  MultiCoreCacheSystem cache(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  for (uint64_t i = 0; i < 65536; ++i) {
    cache.write(i * 64, 1, "init.c", 1);
    cache.write(i * 64, 2, "init.c", 1);
  }
  for (int i = 0; i < 100; ++i) cache.write(0x400000, 1, "a.c", 2);
  for (int i = 0; i < 100; ++i) cache.write(0x400004, 2, "b.c", 3);
  cache.write(0x400008, 3, "c.c", 4);
  // After heavy contention, a later scan must not
  // evict the confirmed false-sharing report.
  for (uint64_t i = 1; i <= 32768; ++i) cache.write(0x400000 + i * 64, 1, "scan.c", 5);
  const auto reports = cache.get_false_sharing_reports(true);
  assert(reports.size() == 1 && reports[0].total_accesses == 201);
  assert(cache.get_stats().false_sharing_events == 1);
  assert(cache.get_stats().false_sharing_limited);
  const auto contention = cache.contention();
  assert(!contention.empty());
  std::ostringstream json;
  JsonOutput::write_false_sharing(json, cache);
  const auto text = json.str();
  const std::string count = "\"count\": 100}";
  assert(text.find(count) != std::string::npos && text.find(count) != text.rfind(count));
  assert(text.find("\"count\": 1}") != std::string::npos);
}

void test_retention_with_mixed_contention() {
  MultiCoreCacheSystem cache(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  for (uint64_t i = 0; i <= 65536; ++i) {
    cache.write(i * 64, 1, "a.c", 1);
    cache.write(i * 64 + (i < 32768 ? 0 : 4), 2, "b.c", 2);
  }
  assert(cache.get_stats().false_sharing_events == 32769);
}

void test_repeated_sharing_witness() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  for (int i = 0; i < 65; ++i) processor.process(*parse_trace_event("S 0x1000 4 a.c:1 T1"));
  processor.process(*parse_trace_event("S 0x1004 4 b.c:2 T2"));
  processor.process(*parse_trace_event("S 0x1008 4 c.c:3 T2"));
  processor.process(*parse_trace_event("S 0x1000 4 a.c:1 T1"));
  const auto reports = processor.get_false_sharing_reports();
  assert(reports.size() == 1 && reports[0].total_accesses == 68);
  const auto compact = processor.get_cache_system().get_false_sharing_reports(true);
  assert(compact[0].accesses.size() == 2 && compact[0].accesses.front().repeats == 63);
  assert(compact[0].accesses.back().file == "c.c" && compact[0].accesses.back().repeats == 1);
  const auto &samples = reports[0].accesses;
  assert(samples.size() == 64 && samples.back().file == "c.c" && samples.back().byte_offset == 8);
  for (size_t i = 0; i < 63; ++i) assert(samples[i].file == "a.c");
}

void test_resident_sharers() {
  CacheLevel a(make_test_l1_config()), b(make_test_l1_config());
  CoherenceController bus(2);
  bus.register_cache(0, &a);
  bus.register_cache(1, &b);
  a.install(0);
  b.install(4);
  assert(bus.get_sharer_count(0) == 2 && bus.detect_false_sharing(4, 64));
  a.install(512);
  a.install(1024);
  assert(bus.get_sharer_count(0) == 1);
  b.access(4, true);
  bus.evict_line(1, 4);
  bus.evict_line(1, 4);
  assert(b.get_stats().writebacks == 1 && b.get_stats().invalidations == 0);
  assert(bus.history().size() == 1 && bus.history().back().type == CoherenceEvent::Writeback);
  assert(bus.get_sharer_count(0) == 0);
}

void test_hot_line_ties_and_threads() {
  MultiCoreTraceProcessor processor(2, make_test_l1_config(), make_test_l2_config(), make_test_l3_config());
  for (auto text : {"L 0x0 4 z.c:2 T1", "L 0x40 4 a.c:3 T1", "L 0x80 4 a.c:2 T2",
                    "L 0xC0 4 b.c:1 T1", "L 0xC0 4 b.c:1 T2", "L 0xC0 4 b.c:1 T2"})
    processor.process(*parse_trace_event(text));
  assert(processor.get_hot_lines(0).empty());
  const auto hot = processor.get_hot_lines(2);
  assert(hot.size() == 2 && hot[0].misses == 2 && hot[0].hits == 1);
  assert(hot[0].threads.size() == 2 && hot[0].threads.count(1) && hot[0].threads.count(2));
  assert(hot[1].file == "a.c" && hot[1].line == 2 && hot[1].threads.size() == 1);
}

int main() {
  test_hot_line_ties_and_threads();
  test_resident_sharers();
  test_repeated_sharing_witness();
  test_sharing_after_initialization();
  test_retention_with_mixed_contention();
  std::cout << "=== Multi-Core Trace Processor Tests ===\n\n";

  test_false_sharing_preserves_byte_offsets();
  test_sharing_examples_and_counts();
  test_suggestions_follow_evidence();
  test_same_offset_is_not_false_sharing();
  test_false_sharing_history_is_sampled_and_counted();

  std::cout << "\n=== All Multi-Core Trace Processor tests passed! ===\n";
  return 0;
}
