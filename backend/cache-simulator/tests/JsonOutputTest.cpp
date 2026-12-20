#include "../include/JsonOutput.hpp"
#include "../profiles/HardwarePresets.hpp"
#include <cassert>
#include <iostream>
#include <sstream>

void test_escape_empty() {
  assert(JsonOutput::escape("") == "");
  std::cout << "[PASS] test_escape_empty\n";
}

void test_escape_no_special() {
  assert(JsonOutput::escape("hello world") == "hello world");
  std::cout << "[PASS] test_escape_no_special\n";
}

void test_escape_quotes() {
  assert(JsonOutput::escape("say \"hello\"") == "say \\\"hello\\\"");
  std::cout << "[PASS] test_escape_quotes\n";
}

void test_escape_backslash() {
  assert(JsonOutput::escape("path\\to\\file") == "path\\\\to\\\\file");
  std::cout << "[PASS] test_escape_backslash\n";
}

void test_escape_mixed() {
  assert(JsonOutput::escape("a\"b\\c") == "a\\\"b\\\\c");
  std::cout << "[PASS] test_escape_mixed\n";
}

void test_escape_control_characters() {
  assert(JsonOutput::escape("line\n\tvalue\r\b\f") == "line\\n\\tvalue\\r\\b\\f");
  std::string with_control = "prefix";
  with_control.push_back('\x01');
  assert(JsonOutput::escape(with_control) == "prefix\\u0001");
  std::cout << "[PASS] test_escape_control_characters\n";
}

void test_coherence_state_char() {
  assert(std::string(JsonOutput::coherence_state_char(CoherenceState::Modified)) == "M");
  assert(std::string(JsonOutput::coherence_state_char(CoherenceState::Exclusive)) == "E");
  assert(std::string(JsonOutput::coherence_state_char(CoherenceState::Shared)) == "S");
  assert(std::string(JsonOutput::coherence_state_char(CoherenceState::Invalid)) == "I");
  std::cout << "[PASS] test_coherence_state_char\n";
}

void test_write_cache_stats() {
  std::ostringstream out;
  CacheStats stats;
  stats.hits = 100;
  stats.misses = 10;
  stats.writebacks = 5;
  stats.compulsory_misses = 3;
  stats.capacity_misses = 4;
  stats.conflict_misses = 3;

  JsonOutput::write_cache_stats(out, "l1d", stats, false);

  std::string json = out.str();
  assert(json.find("\"l1d\"") != std::string::npos);
  assert(json.find("\"hits\": 100") != std::string::npos);
  assert(json.find("\"misses\": 10") != std::string::npos);
  assert(json.find("\"hitRate\"") != std::string::npos);
  assert(json.find("\"compulsory\": 3") != std::string::npos);
  std::cout << "[PASS] test_write_cache_stats\n";
}

void test_write_tlb_stats() {
  std::ostringstream out;
  TLBHierarchyStats stats;
  stats.dtlb.hits = 1000;
  stats.dtlb.misses = 5;
  stats.itlb.hits = 500;
  stats.itlb.misses = 2;

  JsonOutput::write_tlb_stats(out, stats);

  std::string json = out.str();
  assert(json.find("\"tlb\"") != std::string::npos);
  assert(json.find("\"dtlb\"") != std::string::npos);
  assert(json.find("\"itlb\"") != std::string::npos);
  assert(json.find("\"hits\": 1000") != std::string::npos);
  std::cout << "[PASS] test_write_tlb_stats\n";
}

void test_write_timing_stats() {
  std::ostringstream out;
  TimingStats timing;
  timing.total_cycles = 10000;
  timing.l1_hit_cycles = 4000;
  timing.l2_hit_cycles = 3000;
  timing.l3_hit_cycles = 2000;
  timing.memory_cycles = 1000;

  LatencyConfig latency;
  latency.l1_hit = 4;
  latency.l2_hit = 12;
  latency.l3_hit = 40;
  latency.memory = 200;

  JsonOutput::write_timing_stats(out, timing, 1000, latency);

  std::string json = out.str();
  assert(json.find("\"timing\"") != std::string::npos);
  assert(json.find("\"totalCycles\"") != std::string::npos);
  assert(json.find("\"avgLatency\"") != std::string::npos);
  assert(json.find("\"breakdown\"") != std::string::npos);
  std::cout << "[PASS] test_write_timing_stats\n";
}

void test_write_binary_attribution() {
  TraceManifest manifest;
  manifest.version = 2;
  manifest.capture =
      TraceCapture{"clang-cl", "i686-pc-windows-msvc", 32, 2, 10000000, true};
  manifest.images.push_back(
      {1, "sha256:" + std::string(64, 'a'), "old game.exe", 0x400000,
       0x420000});

  CodeHotspot hotspot;
  hotspot.location = {1, 0x12f40};
  hotspot.accesses = 10;
  hotspot.reads = 8;
  hotspot.writes = 2;
  hotspot.l1d_hits = 7;
  hotspot.l1d_misses = 3;
  hotspot.l2_hits = 1;
  hotspot.memory_accesses = 2;

  std::ostringstream out;
  JsonOutput::write_binary_attribution(
      out, manifest, {hotspot}, make_educational_config());
  const std::string json = out.str();
  assert(json.find("\"traceFormat\":2") != std::string::npos);
  assert(json.find("\"sampleRate\":2") != std::string::npos);
  assert(json.find("\"truncated\":true") != std::string::npos);
  assert(json.find("\"name\":\"old game.exe\"") != std::string::npos);
  assert(json.find("\"rva\":\"0x00012f40\"") != std::string::npos);
  assert(json.find("\"accesses\":10") != std::string::npos);
  assert(json.find("\"l1dMisses\":3") != std::string::npos);
  assert(json.find("\"estimatedMemoryStallCycles\"") != std::string::npos);
  assert(json.find("\"navigationConfidence\":\"unresolved\"") != std::string::npos);
  assert(json.find("instruction-exact") == std::string::npos);
  std::cout << "[PASS] test_write_binary_attribution\n";
}

void test_write_trace_completeness() {
  TraceManifest manifest;
  {
    // No trailer: the program terminated abnormally.
    std::ostringstream out;
    JsonOutput::write_trace_completeness(out, manifest, 42);
    assert(out.str() ==
           "\"traceCompleteness\":{\"endMarker\":false,\"limitReached\":false,"
           "\"eventsEmitted\":42,\"eventsObserved\":42}");
  }
  {
    manifest.end = TraceEnd{500, 9000};
    std::ostringstream out;
    JsonOutput::write_trace_completeness(out, manifest, 500);
    assert(out.str() ==
           "\"traceCompleteness\":{\"endMarker\":true,\"limitReached\":true,"
           "\"eventsEmitted\":500,\"eventsObserved\":9000}");
  }
  {
    manifest.end = TraceEnd{7, 7};
    std::ostringstream out;
    JsonOutput::write_trace_completeness(out, manifest, 7);
    assert(out.str().find("\"endMarker\":true,\"limitReached\":false") !=
           std::string::npos);
  }
  {
    manifest.end = TraceEnd{2, 2};
    std::ostringstream out;
    JsonOutput::write_trace_completeness(out, manifest, 1);
    assert(out.str().find("\"countMismatch\":true") != std::string::npos);
  }
  std::cout << "[PASS] test_write_trace_completeness\n";
}

void test_write_execution_stats() {
  std::ostringstream out;
  BranchPredictionStats branch;
  branch.total = 10;
  branch.mispredictions = 2;

  BranchSiteStats site;
  site.file = "branch.c";
  site.line = 42;
  site.total = 5;
  site.mispredictions = 2;

  PipelineStats pipeline;
  pipeline.instructions = 100;
  pipeline.base_cycles = 25;
  pipeline.frontend_stall_cycles = 4;
  pipeline.l2_stall_cycles = 3;
  pipeline.l3_stall_cycles = 2;
  pipeline.dram_stall_cycles = 50;
  pipeline.branch_stall_cycles = 28;

  JsonOutput::write_execution_stats(out, branch, {site}, pipeline);

  std::string json = out.str();
  assert(json.find("\"execution\"") != std::string::npos);
  assert(json.find("\"available\": true") != std::string::npos);
  assert(json.find("\"pipeline\"") != std::string::npos);
  assert(json.find("\"branchPrediction\"") != std::string::npos);
  assert(json.find("\"hotBranches\"") != std::string::npos);
  assert(json.find("\"branch.c\"") != std::string::npos);
  assert(json.find("\"memoryStallCycles\": 55") != std::string::npos);
  std::cout << "[PASS] test_write_execution_stats\n";
}

void test_write_execution_unavailable() {
  std::ostringstream out;
  JsonOutput::write_execution_unavailable(out, "multi-core mode");

  std::string json = out.str();
  assert(json.find("\"execution\"") != std::string::npos);
  assert(json.find("\"available\": false") != std::string::npos);
  assert(json.find("\"reason\": \"multi-core mode\"") != std::string::npos);
  std::cout << "[PASS] test_write_execution_unavailable\n";
}

void test_write_execution_subsystem_stats() {
  std::ostringstream out;
  BranchPredictionStats branch;
  branch.total = 4;
  branch.mispredictions = 1;

  PipelineStats pipeline;
  pipeline.instructions = 40;
  pipeline.base_cycles = 10;
  pipeline.branch_stall_cycles = 14;

  JsonOutput::write_execution_subsystem_stats(out, branch, {}, pipeline);

  std::string json = out.str();
  assert(json.find("\"subsystems\"") != std::string::npos);
  assert(json.find("\"execution\"") != std::string::npos);
  assert(json.find("\"available\": true") != std::string::npos);
  assert(json.find("\"branchPrediction\"") != std::string::npos);
  std::cout << "[PASS] test_write_execution_subsystem_stats\n";
}

void test_write_bottleneck_summary_and_annotations() {
  std::ostringstream summary_out;
  BottleneckSummary summary;
  summary.primary_bottleneck = "memory";
  summary.estimated_cycles = 1000;
  summary.bottleneck_share = 0.5;
  summary.confidence = "high";
  summary.reason = "Memory stalls dominate.";
  summary.has_top_source = true;
  summary.top_source.file = "pointer.c";
  summary.top_source.line = 27;
  summary.top_source.subsystem = "memory";
  summary.top_source.cycles = 500;

  JsonOutput::write_bottleneck_summary(summary_out, summary);
  std::string summary_json = summary_out.str();
  assert(summary_json.find("\"summary\"") != std::string::npos);
  assert(summary_json.find("\"primaryBottleneck\": \"memory\"") != std::string::npos);
  assert(summary_json.find("\"topSource\"") != std::string::npos);
  assert(summary_json.find("\"pointer.c\"") != std::string::npos);

  std::ostringstream annotations_out;
  SourceAnnotation annotation;
  annotation.subsystem = "memory";
  annotation.severity = "high";
  annotation.file = "pointer.c";
  annotation.line = 27;
  annotation.label = "Memory stall source";
  annotation.detail = "Memory stalls account for 50% of cycles.";
  annotation.cycles = 500;
  annotation.misses = 10;
  annotation.share = 0.5;

  JsonOutput::write_source_annotations(annotations_out, {annotation});
  std::string annotations_json = annotations_out.str();
  assert(annotations_json.find("\"sourceAnnotations\"") != std::string::npos);
  assert(annotations_json.find("\"metrics\"") != std::string::npos);
  assert(annotations_json.find("\"cycles\": 500") != std::string::npos);
  std::cout << "[PASS] test_write_bottleneck_summary_and_annotations\n";
}

void test_write_hot_lines() {
  std::ostringstream out;
  std::vector<SourceStats> hot;

  SourceStats s1;
  s1.file = "main.c";
  s1.line = 10;
  s1.hits = 100;
  s1.misses = 5;
  hot.push_back(s1);

  SourceStats s2;
  s2.file = "util.c";
  s2.line = 20;
  s2.hits = 50;
  s2.misses = 10;
  hot.push_back(s2);

  JsonOutput::write_hot_lines(out, hot);

  std::string json = out.str();
  assert(json.find("\"hotLines\"") != std::string::npos);
  assert(json.find("\"main.c\"") != std::string::npos);
  assert(json.find("\"util.c\"") != std::string::npos);
  assert(json.find("\"line\": 10") != std::string::npos);
  assert(json.find("\"missRate\"") != std::string::npos);
  std::cout << "[PASS] test_write_hot_lines\n";
}

void test_write_suggestions() {
  std::ostringstream out;
  std::vector<OptimizationSuggestion> suggestions;

  OptimizationSuggestion s;
  s.type = "cache_miss";
  s.severity = "high";
  s.location = "main.c:10";
  s.message = "High miss rate detected";
  s.fix = "Consider blocking";
  suggestions.push_back(s);

  JsonOutput::write_suggestions(out, suggestions);

  std::string json = out.str();
  assert(json.find("\"suggestions\"") != std::string::npos);
  assert(json.find("\"type\": \"cache_miss\"") != std::string::npos);
  assert(json.find("\"severity\": \"high\"") != std::string::npos);
  std::cout << "[PASS] test_write_suggestions\n";
}

void test_write_coherence_stats() {
  std::ostringstream out;
  MultiCoreStats stats;
  stats.coherence_invalidations = 42;
  stats.false_sharing_events = 3;
  JsonOutput::write_coherence_stats(out, stats);

  std::string json = out.str();
  assert(json.find("\"coherence\"") != std::string::npos);
  assert(json.find("\"invalidations\": 42") != std::string::npos);
  assert(json.find("\"falseSharingEvents\": 3") != std::string::npos);
  std::cout << "[PASS] test_write_coherence_stats\n";
}

void test_write_prefetch_stats() {
  std::ostringstream out;
  PrefetchStats stats;
  stats.prefetches_issued = 100;
  stats.prefetches_useful = 80;

  JsonOutput::write_prefetch_stats(out, "stream", 4, stats);

  std::string json = out.str();
  assert(json.find("\"prefetch\"") != std::string::npos);
  assert(json.find("\"policy\": \"stream\"") != std::string::npos);
  assert(json.find("\"degree\": 4") != std::string::npos);
  assert(json.find("\"issued\": 100") != std::string::npos);
  assert(json.find("\"accuracy\"") != std::string::npos);
  std::cout << "[PASS] test_write_prefetch_stats\n";
}

void test_write_cache_config() {
  std::ostringstream out;
  auto cfg = make_educational_config();

  JsonOutput::write_cache_config(out, cfg);

  std::string json = out.str();
  assert(json.find("\"cacheConfig\"") != std::string::npos);
  assert(json.find("\"l1d\"") != std::string::npos);
  assert(json.find("\"l2\"") != std::string::npos);
  assert(json.find("\"l3\"") != std::string::npos);
  assert(json.find("\"sizeKB\"") != std::string::npos);
  assert(json.find("\"assoc\"") != std::string::npos);
  assert(json.find("\"lineSize\"") != std::string::npos);
  std::cout << "[PASS] test_write_cache_config\n";
}

void test_write_profile_metadata() {
  std::ostringstream out;
  HardwareProfileMetadata profile{
      "intel14", "Intel 14th Gen", "Intel", "x86_64", "client",
      "directional"};
  auto cfg = make_intel_14th_gen_config();

  JsonOutput::write_profile_metadata(out, profile, cfg, "adaptive", 4, 1);

  std::string json = out.str();
  assert(json.find("\"profile\"") != std::string::npos);
  assert(json.find("\"displayName\": \"Intel 14th Gen\"") != std::string::npos);
  assert(json.find("\"vendor\": \"Intel\"") != std::string::npos);
  assert(json.find("\"modelConfidence\": \"directional\"") != std::string::npos);
  assert(json.find("\"details\"") != std::string::npos);
  assert(json.find("\"executionCore\"") != std::string::npos);
  assert(json.find("\"issueWidth\": 4") != std::string::npos);
  assert(json.find("\"activePolicy\": \"adaptive\"") != std::string::npos);
  assert(json.find("\"dtlb\"") != std::string::npos);
  assert(json.find("\"l1HitCycles\"") != std::string::npos);
  assert(json.find("\"activeCores\": 1") != std::string::npos);
  cfg.inclusion_policy = InclusionPolicy::Exclusive;
  std::ostringstream streamed;
  JsonOutput::write_profile_metadata(streamed, profile, cfg, "none", 0, 1, true);
  assert(streamed.str().find("\"inclusion\": \"exclusive\"") != std::string::npos);
  assert(streamed.str().find("\"effectiveInclusion\": \"non-inclusive-non-exclusive\"") != std::string::npos);
  std::cout << "[PASS] test_write_profile_metadata\n";
}

void test_write_stream_start() {
  std::ostringstream out;
  JsonOutput::write_stream_start(out, "intel", true);

  std::string json = out.str();
  assert(json.find("\"type\":\"start\"") != std::string::npos);
  assert(json.find("\"config\":\"intel\"") != std::string::npos);
  assert(json.find("\"multicore\":true") != std::string::npos);

  std::ostringstream escaped_out;
  JsonOutput::write_stream_start(escaped_out, "bad\"name\n", false);
  const std::string escaped = escaped_out.str();
  assert(escaped.find("\"config\":\"bad\\\"name\\n\"") != std::string::npos);
  assert(escaped.find("bad\"name\n") == std::string::npos);
  std::cout << "[PASS] test_write_stream_start\n";
}

void test_write_stream_progress() {
  std::ostringstream out;
  CacheStats l1, l2, l3;
  l1.hits = 100;
  l1.misses = 10;
  l2.hits = 8;
  l2.misses = 2;
  l3.hits = 1;
  l3.misses = 1;

  std::vector<JsonOutput::TimelineEvent> timeline;
  JsonOutput::TimelineEvent e;
  e.index = 1;
  e.is_write = false;
  e.line_size = 64;
  e.hit_levels = {1, 4};
  e.address = 0x1000;
  e.file = "test.c";
  e.line = 10;
  timeline.push_back(e);

  JsonOutput::write_stream_progress(out, 110, 2, l1, l2, l3, 5, timeline);

  std::string json = out.str();
  assert(json.find("\"type\":\"progress\"") != std::string::npos);
  assert(json.find("\"events\":110") != std::string::npos);
  assert(json.find("\"threads\":2") != std::string::npos);
  assert(json.find("\"timeline\"") != std::string::npos);
  assert(json.find(R"("l":1,"a":4096,"f":"test.c","n":10},{"i":1,"t":"R","l":4,"a":4160)") != std::string::npos);
  std::cout << "[PASS] test_write_stream_progress\n";
}

void test_escape_file_paths() {
  // Test file paths with special characters
  std::string path = "C:\\Users\\test\\file.cpp";
  std::string escaped = JsonOutput::escape(path);
  assert(escaped == "C:\\\\Users\\\\test\\\\file.cpp");
  std::cout << "[PASS] test_escape_file_paths\n";
}

int main() {
  std::cout << "Running JsonOutput tests...\n\n";

  // Escape function tests
  test_escape_empty();
  test_escape_no_special();
  test_escape_quotes();
  test_escape_backslash();
  test_escape_mixed();
  test_escape_control_characters();
  test_escape_file_paths();

  // State helpers
  test_coherence_state_char();

  // Output formatting tests
  test_write_cache_stats();
  test_write_tlb_stats();
  test_write_timing_stats();
  test_write_binary_attribution();
  test_write_trace_completeness();
  test_write_execution_stats();
  test_write_execution_unavailable();
  test_write_execution_subsystem_stats();
  test_write_bottleneck_summary_and_annotations();
  test_write_hot_lines();
  test_write_suggestions();
  test_write_coherence_stats();
  test_write_prefetch_stats();
  test_write_cache_config();
  test_write_profile_metadata();

  // Streaming mode tests
  test_write_stream_start();
  test_write_stream_progress();

  std::cout << "\n=== All 25 JsonOutput tests passed! ===\n";
  return 0;
}
