#include "../include/TraceProcessor.hpp"
#include "../include/TraceEvent.hpp"
#include "../include/FastIO.hpp"
#include "../profiles/HardwarePresets.hpp"
#include <cassert>
#include <iostream>
#include <string>

// Use educational config for predictable results
CacheHierarchyConfig make_test_hierarchy() {
  return make_educational_config();
}

void test_basic_read_event() {
  TraceProcessor processor(make_test_hierarchy());

  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = false;
  event.thread_id = 0;
  event.file = "test.c";
  event.line = 10;

  processor.process(event);

  auto stats = processor.get_stats();
  assert(stats.l1d.total_accesses() == 1);
  assert(stats.l1d.misses == 1);  // First access is a miss
  std::cout << "[PASS] test_basic_read_event\n";
}

void test_basic_write_event() {
  TraceProcessor processor(make_test_hierarchy());

  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = true;
  event.thread_id = 0;
  event.file = "test.c";
  event.line = 10;

  processor.process(event);

  auto stats = processor.get_stats();
  assert(stats.l1d.total_accesses() == 1);
  std::cout << "[PASS] test_basic_write_event\n";
}

void test_repeated_access_hits() {
  TraceProcessor processor(make_test_hierarchy());

  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = false;
  event.thread_id = 0;

  // First access - miss
  processor.process(event);
  // Second access - hit
  processor.process(event);

  auto stats = processor.get_stats();
  assert(stats.l1d.hits == 1);
  assert(stats.l1d.misses == 1);
  std::cout << "[PASS] test_repeated_access_hits\n";
}

void test_hot_lines_tracking() {
  TraceProcessor processor(make_test_hierarchy());

  // Access from different source lines
  TraceEvent event1;
  event1.address = 0x1000;
  event1.size = 4;
  event1.is_write = false;
  event1.file = "test.c";
  event1.line = 10;

  TraceEvent event2;
  event2.address = 0x2000;
  event2.size = 4;
  event2.is_write = false;
  event2.file = "test.c";
  event2.line = 20;

  // Line 10: 3 accesses (1 miss, 2 hits)
  processor.process(event1);
  processor.process(event1);
  processor.process(event1);

  // Line 20: 5 accesses (1 miss, 4 hits)
  processor.process(event2);
  processor.process(event2);
  processor.process(event2);
  processor.process(event2);
  processor.process(event2);

  auto hot = processor.get_hot_lines(10);
  assert(hot.size() == 2);
  // Sorted by misses, both have 1 miss
  std::cout << "[PASS] test_hot_lines_tracking\n";
}

void test_reported_lines_carry_memory_misses() {
  TraceProcessor processor(make_test_hierarchy());

  auto access = [&](uint64_t address, uint32_t line) {
    TraceEvent event;
    event.address = address;
    event.size = 4;
    event.file = "metric.c";
    event.line = line;
    processor.process(event);
  };

  // Line 10: three cold lines, each misses every level.
  access(0x10000, 10);
  access(0x20000, 10);
  access(0x30000, 10);
  // Line 20: one cold line.
  access(0x40000, 20);
  // Line 30: re-reads a resident line, so it never misses.
  access(0x10000, 30);

  assert(processor.get_reported_lines(0).empty());
  assert(processor.get_hot_lines(0).empty());
  assert(processor.get_source_annotations(0).empty());
  const auto top = processor.get_reported_lines(1);
  assert(!top.empty());
  assert(top.front().line == 10);
  assert(top.front().misses == 3);
  assert(top.front().memory_misses == 3);

  const auto all = processor.get_reported_lines(10);
  bool saw_line_20 = false;
  for (const auto &entry : all) {
    // Every reported line leads on at least one metric.
    assert(entry.misses > 0 || entry.memory_misses > 0 ||
           entry.total_stall_cycles() > 0 || entry.branch_mispredictions > 0);
    if (entry.line == 20) {
      saw_line_20 = true;
      assert(entry.memory_misses == 1);
    }
  }
  assert(saw_line_20);
  assert(std::count_if(all.begin(), all.end(), [](const auto &row) { return row.line == 10; }) == 1);
  processor.reset();
  for (int i = 800; i > 0; --i) access(0x100000 + i * 64, i);
  const auto tied = processor.get_hot_lines(5);
  assert(tied.size() == 5);
  for (size_t i = 0; i < tied.size(); ++i) assert(tied[i].line == i + 1);
  assert(processor.get_source_annotations(3).size() == 3);
  processor.reset();
  assert(tied.front().file == "metric.c");
  // Ordered by L1 misses.
  for (size_t i = 1; i < all.size(); i++) assert(all[i - 1].misses >= all[i].misses);
  std::cout << "[PASS] test_reported_lines_carry_memory_misses\n";
}

void test_source_keys_own_short_filename_storage() {
  TraceProcessor processor(make_test_hierarchy());

  for (uint32_t i = 0; i < 200; ++i) {
    TraceEvent event;
    event.address = 0x1000 + static_cast<uint64_t>(i) * 64;
    event.size = 4;
    event.file = "f" + std::to_string(i) + ".c";
    event.line = i + 1;
    processor.process(event);
  }

  const auto hot = processor.get_hot_lines(200);
  assert(hot.size() == 200);
  for (const auto &entry : hot) {
    assert(!entry.file.empty());
    assert(entry.file.front() == 'f');
    assert(entry.file.size() >= 2);
    assert(entry.file.compare(entry.file.size() - 2, 2, ".c") == 0);
  }
  std::cout << "[PASS] test_source_keys_own_short_filename_storage\n";
}

void test_bottleneck_summary_and_source_annotations() {
  TraceProcessor processor(make_test_hierarchy());

  TraceEvent event;
  event.address = 0x100000;
  event.size = 4;
  event.is_write = false;
  event.file = "pointer.c";
  event.line = 27;

  processor.process(event);

  auto summary = processor.get_bottleneck_summary();
  assert(summary.primary_bottleneck == "memory");
  assert(summary.estimated_cycles > 0);
  assert(summary.has_top_source);
  assert(summary.top_source.file == "pointer.c");
  assert(summary.top_source.line == 27);

  auto annotations = processor.get_source_annotations(4);
  assert(!annotations.empty());
  assert(annotations[0].subsystem == "memory");
  assert(annotations[0].file == "pointer.c");
  assert(annotations[0].cycles > 0);
  std::cout << "[PASS] test_bottleneck_summary_and_source_annotations\n";
}

void test_event_callback() {
  TraceProcessor processor(make_test_hierarchy());

  int callback_count = 0;
  bool saw_miss = false;
  bool saw_hit = false;

  processor.set_event_callback([&](const EventResult& r) {
    callback_count++;
    if (r.l1_hit) saw_hit = true;
    else saw_miss = true;
  });

  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = false;

  processor.process(event);  // miss
  processor.process(event);  // hit

  assert(callback_count == 2);
  assert(saw_miss);
  assert(saw_hit);
  std::cout << "[PASS] test_event_callback\n";
}

void test_prefetching_enabled() {
  TraceProcessor processor(make_test_hierarchy());
  processor.enable_prefetching(PrefetchPolicy::NEXT_LINE, 2);

  // Sequential access should trigger prefetching
  for (int i = 0; i < 10; i++) {
    TraceEvent event;
    event.address = 0x1000 + (i * 64);  // Each cache line
    event.size = 4;
    event.is_write = false;
    processor.process(event);
  }

  auto pf_stats = processor.get_prefetch_stats();
  // With next-line prefetching, we should have issued some prefetches
  assert(pf_stats.prefetches_issued > 0);
  std::cout << "[PASS] test_prefetching_enabled\n";
}

void test_code_hotspot_tracking() {
  TraceProcessor processor(make_test_hierarchy());
  TraceEvent event;
  event.address = 0x4000;
  event.size = 4;
  event.code_location = TraceCodeLocation{1, 0x1234};

  processor.process(event);
  event.is_write = true;
  processor.process(event);

  const auto hotspots = processor.get_code_hotspots();
  assert(hotspots.size() == 1);
  assert(hotspots[0].location == *event.code_location);
  assert(hotspots[0].accesses == 2);
  assert(hotspots[0].reads == 1);
  assert(hotspots[0].writes == 1);
  assert(hotspots[0].l1d_hits == 1);
  assert(hotspots[0].l1d_misses == 1);
  std::cout << "[PASS] test_code_hotspot_tracking\n";
}

void test_parse_trace_event_read() {
  auto event = parse_trace_event("L 0x7fff1234 4 main.c:10 T0");
  assert(event.has_value());
  assert(event->address == 0x7fff1234);
  assert(event->size == 4);
  assert(event->is_write == false);
  assert(event->is_icache == false);
  assert(event->file == "main.c");
  assert(event->line == 10);
  assert(event->thread_id == 0);
  std::cout << "[PASS] test_parse_trace_event_read\n";
}

void test_parse_trace_event_write() {
  auto event = parse_trace_event("S 0xdeadbeef 8 foo.cpp:42 T1");
  assert(event.has_value());
  assert(event->address == 0xdeadbeef);
  assert(event->size == 8);
  assert(event->is_write == true);
  assert(event->file == "foo.cpp");
  assert(event->line == 42);
  assert(event->thread_id == 1);
  std::cout << "[PASS] test_parse_trace_event_write\n";
}

void test_parse_trace_event_icache() {
  auto event = parse_trace_event("I 0x400000 4 main.c:1 T0");
  assert(event.has_value());
  assert(event->is_icache == true);
  assert(event->is_write == false);
  std::cout << "[PASS] test_parse_trace_event_icache\n";
}

void test_parse_trace_event_invalid() {
  auto event = parse_trace_event("invalid line");
  assert(!event.has_value());
  assert(!parse_trace_event("L 0x1000 4 main.c:not-a-line T0").has_value());
  assert(!parse_trace_event("L 0x1000 4 main.c:10 T99999999999999999999").has_value());
  std::cout << "[PASS] test_parse_trace_event_invalid\n";
}

void test_parse_trace_event_empty() {
  auto event = parse_trace_event("");
  assert(!event.has_value());
  std::cout << "[PASS] test_parse_trace_event_empty\n";
}

void test_parse_trace_event_comment() {
  auto event = parse_trace_event("# This is a comment");
  assert(!event.has_value());
  std::cout << "[PASS] test_parse_trace_event_comment\n";
}

void test_parse_trace_event_capture_pc() {
  auto event = parse_trace_event(
      "L 0x1000 4 unknown:0 T3 C0x4012f4 B0x400000 R0x12f4");
  assert(event.has_value());
  assert(event->thread_id == 3);
  assert(event->code_address.has_value());
  assert(*event->code_address == 0x4012f4ULL);
  assert(event->code_image_base == 0x400000ULL);
  assert(event->code_rva == 0x12f4ULL);
  assert(!event->code_site_id.has_value());
  std::cout << "[PASS] test_parse_trace_event_capture_pc\n";
}

void test_parse_trace_event_v2_site() {
  auto event = parse_trace_event(
      "S 0x2000 8 unknown:0 T4 K7 future-extension");
  assert(event.has_value());
  assert(event->thread_id == 4);
  assert(event->code_site_id.has_value());
  assert(*event->code_site_id == 7);
  assert(!event->code_address.has_value());
  std::cout << "[PASS] test_parse_trace_event_v2_site\n";
}

void test_parse_trace_event_invalid_attribution() {
  assert(!parse_trace_event(
      "L 0x1000 4 unknown:0 T1 C401000").has_value());
  assert(!parse_trace_event(
      "L 0x1000 4 unknown:0 T1 K4294967296").has_value());
  assert(!parse_trace_event(
      "L 0x1000 4 unknown:0 T1 C0x1 C0x2").has_value());
  std::cout << "[PASS] test_parse_trace_event_invalid_attribution\n";
}

void test_fast_parser_capture_pc() {
  const std::string line =
      "L 0x1000 4 unknown:0 T5 C0x4012f4 B0x400000 R0x12f4 K9";
  auto event = parse_trace_event_fast(line.data(), line.data() + line.size());
  assert(event.has_value());
  assert(event->thread_id == 5);
  assert(event->code_address.has_value());
  assert(*event->code_address == 0x4012f4ULL);
  assert(event->code_image_base == 0x400000ULL);
  assert(event->code_rva == 0x12f4ULL);
  assert(event->code_site_id.has_value());
  assert(*event->code_site_id == 9);
  std::cout << "[PASS] test_fast_parser_capture_pc\n";
}

void test_cross_cache_line_access() {
  TraceProcessor processor(make_test_hierarchy());

  // Access that spans two cache lines
  TraceEvent event;
  event.address = 0x103C;  // Near end of cache line
  event.size = 16;         // Spans into next line
  event.is_write = false;

  processor.process(event);

  auto stats = processor.get_stats();
  // Should generate 2 cache accesses
  assert(stats.l1d.total_accesses() == 2);
  std::cout << "[PASS] test_cross_cache_line_access\n";
}

void test_stats_timing() {
  TraceProcessor processor(make_test_hierarchy());

  // Generate some hits and misses
  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = false;

  processor.process(event);  // miss
  processor.process(event);  // hit

  auto stats = processor.get_stats();
  auto timing = stats.timing;

  // Should have tracked some cycles
  assert(timing.total_cycles > 0);
  assert(timing.l1_hit_cycles > 0 || timing.l2_hit_cycles > 0 ||
         timing.l3_hit_cycles > 0 || timing.memory_cycles > 0);
  std::cout << "[PASS] test_stats_timing\n";
}

void test_tlb_simulation() {
  TraceProcessor processor(make_test_hierarchy());

  TraceEvent event;
  event.address = 0x1000;
  event.size = 4;
  event.is_write = false;

  processor.process(event);

  auto& cache_sys = processor.get_cache_system();
  auto tlb_stats = cache_sys.get_tlb_stats();

  // Should have at least one TLB access
  assert(tlb_stats.dtlb.total_accesses() >= 1);
  std::cout << "[PASS] test_tlb_simulation\n";
}

// =====================================================================
// Pin tool trace format compatibility tests
// These verify that output produced by cache_profiler.cpp is parseable.
// =====================================================================

void test_pin_load_format_no_source() {
  // Pin emits unknown:0 when no debug info available
  auto event = parse_trace_event("L 0x7fff5fbff8e0 4 unknown:0 T0");
  assert(event.has_value());
  assert(event->address == 0x7fff5fbff8e0ULL);
  assert(event->size == 4);
  assert(!event->is_write);
  assert(event->thread_id == 0);
  assert(event->file == "unknown");
  assert(event->line == 0);
  std::cout << "[PASS] test_pin_load_format_no_source\n";
}

void test_pin_store_format_no_source() {
  // Pin store with no debug info
  auto event = parse_trace_event("S 0xdeadbeef00 8 unknown:0 T1");
  assert(event.has_value());
  assert(event->address == 0xdeadbeef00ULL);
  assert(event->size == 8);
  assert(event->is_write);
  assert(event->thread_id == 1);
  std::cout << "[PASS] test_pin_store_format_no_source\n";
}

void test_pin_load_path_qualified_source() {
  // Pin often records absolute paths for system library accesses
  auto event = parse_trace_event("L 0x400100 4 /usr/lib/libc.so.6:0 T0");
  assert(event.has_value());
  assert(event->address == 0x400100ULL);
  assert(event->size == 4);
  assert(!event->is_write);
  assert(event->file == "/usr/lib/libc.so.6");
  assert(event->line == 0);
  assert(event->thread_id == 0);
  std::cout << "[PASS] test_pin_load_path_qualified_source\n";
}

void test_pin_store_format_with_source() {
  // Pin store with debug info
  auto event = parse_trace_event("S 0x600200 8 foo.cpp:99 T2");
  assert(event.has_value());
  assert(event->address == 0x600200ULL);
  assert(event->size == 8);
  assert(event->is_write);
  assert(event->file == "foo.cpp");
  assert(event->line == 99);
  assert(event->thread_id == 2);
  std::cout << "[PASS] test_pin_store_format_with_source\n";
}

void test_pin_windows_path_source() {
  auto event = parse_trace_event(
      "L 0x401000 4 C:\\games\\engine\\renderer.cpp:314 T3");
  assert(event.has_value());
  assert(event->address == 0x401000ULL);
  assert(event->file == "C:\\games\\engine\\renderer.cpp");
  assert(event->line == 314);
  assert(event->thread_id == 3);
  std::cout << "[PASS] test_pin_windows_path_source\n";
}

void test_pin_multibyte_access() {
  // 16-byte access (e.g. XMM register load)
  auto event = parse_trace_event("L 0x1000 16 memops.c:7 T0");
  assert(event.has_value());
  assert(event->address == 0x1000ULL);
  assert(event->size == 16);
  assert(!event->is_write);
  assert(event->file == "memops.c");
  assert(event->line == 7);
  assert(event->thread_id == 0);
  std::cout << "[PASS] test_pin_multibyte_access\n";
}

void test_pin_high_thread_id() {
  // Multi-threaded workload with thread 15
  auto event = parse_trace_event("L 0x1000 4 thread.c:1 T15");
  assert(event.has_value());
  assert(event->address == 0x1000ULL);
  assert(event->size == 4);
  assert(!event->is_write);
  assert(event->file == "thread.c");
  assert(event->line == 1);
  assert(event->thread_id == 15);
  std::cout << "[PASS] test_pin_high_thread_id\n";
}

void test_source_rows_keep_existing_keys_after_limit() {
  SourceRows<SourceStats> rows;
  TraceEvent event;
  event.file = std::string(120, 'a') + "/a.cpp";
  event.line = 9;
  const auto original = event.file;
  rows.get(event, 2)->hits = 7;
  event.file = "short.c";
  rows.get(event, 2)->hits = 3;
  ++event.line;
  assert(!rows.get(event, 2));
  event.file = original;
  --event.line;
  assert(rows.get(event, 2)->hits == 7);
  rows.clear();
  assert(rows.get(event, 2)->hits == 0);
}

int main() {
  std::cout << "Running TraceProcessor tests...\n\n";

  // Basic processing
  test_basic_read_event();
  test_basic_write_event();
  test_repeated_access_hits();
  test_hot_lines_tracking();
  test_source_keys_own_short_filename_storage();
  test_source_rows_keep_existing_keys_after_limit();
  test_reported_lines_carry_memory_misses();
  test_bottleneck_summary_and_source_annotations();
  test_event_callback();
  test_prefetching_enabled();
  test_code_hotspot_tracking();

  // Trace parsing
  test_parse_trace_event_read();
  test_parse_trace_event_write();
  test_parse_trace_event_icache();
  test_parse_trace_event_invalid();
  test_parse_trace_event_empty();
  test_parse_trace_event_comment();
  test_parse_trace_event_capture_pc();
  test_parse_trace_event_v2_site();
  test_parse_trace_event_invalid_attribution();
  test_fast_parser_capture_pc();

  // Advanced features
  test_cross_cache_line_access();
  test_stats_timing();
  test_tlb_simulation();

  // Pin tool trace format compatibility
  test_pin_load_format_no_source();
  test_pin_store_format_no_source();
  test_pin_load_path_qualified_source();
  test_pin_store_format_with_source();
  test_pin_windows_path_source();
  test_pin_multibyte_access();
  test_pin_high_thread_id();

  std::cout << "\n=== All 31 TraceProcessor tests passed! ===\n";
  return 0;
}
