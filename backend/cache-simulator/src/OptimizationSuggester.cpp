#include "include/OptimizationSuggester.hpp"
#include <sstream>
#include <unordered_set>

std::vector<OptimizationSuggestion>
OptimizationSuggester::analyze(const MultiCoreCacheSystem &cache,
                               const std::vector<MultiCoreSourceStats> &hot_lines,
                               const MultiCoreStats &stats) {

  std::vector<OptimizationSuggestion> suggestions;

  // Offset samples do not establish object boundaries, overlap or a padding size.
  // Keep one suggestion per source site. The sharing report retains each address.
  std::unordered_set<std::string> sites;
  cache.for_each_sharing_line([&](uint64_t address, const auto &history) {
    std::string location;
    for (const auto &a : history.samples) {
      if (a.file.empty() || (!a.is_write && !location.empty())) continue;
      location = a.file + ":" + std::to_string(a.line);
      if (a.is_write) break;
    }
    if (location.empty()) {
      std::ostringstream hex;
      hex << "0x" << std::hex << address;
      location = hex.str();
    }
    if (!sites.insert(location).second) return;
    suggestions.push_back({
        "false_sharing", "medium", location,
        "Threads touched different offsets in the same cache line, including a write",
        "Check whether the fields are independent and active together. If so, try "
        "separating them onto distinct " + std::to_string(cache.get_line_size()) +
            "-byte lines and measure again."});
  });

  // Analyze hot lines with high miss rates
  for (const auto &line : hot_lines) {
    if (line.miss_rate() > 0.5 && line.misses > 100) {
      std::string loc = line.file + ":" + std::to_string(line.line);

      suggestions.push_back({
          "high_miss_rate",
          line.miss_rate() > 0.8 ? "high" : "medium",
          loc,
          "High cache miss rate (" +
              std::to_string(static_cast<int>(line.miss_rate() * 100)) +
              "%) indicates poor cache utilization",
          "Consider restructuring data access pattern or improving spatial "
          "locality"});
    }

    // Multi-threaded hot spots
    if (line.threads.size() > 1 && line.misses > 50) {
      std::string loc = line.file + ":" + std::to_string(line.line);
      suggestions.push_back({
          "contention",
          "medium",
          loc,
          "Multiple threads (" + std::to_string(line.threads.size()) +
              ") accessing this location",
          "Consider thread-local copies or reducing shared data access"});
    }
  }

  // Overall cache efficiency suggestions
  const double l1_miss_rate = stats.combined_l1().miss_rate();
  if (l1_miss_rate > 0.3) {
    suggestions.push_back(
        {"poor_locality",
         "medium",
         "overall",
         "L1 cache miss rate is high (" +
             std::to_string(static_cast<int>(l1_miss_rate * 100)) + "%)",
         "Review data structures for cache-friendly layout (arrays vs linked "
         "lists, struct of arrays vs array of structs)"});
  }

  // High coherence traffic
  if (stats.coherence_invalidations > 1000) {
    suggestions.push_back(
        {"coherence_traffic",
         "high",
         "overall",
         "High coherence traffic (" +
             std::to_string(stats.coherence_invalidations) +
             " invalidations)",
         "Reduce sharing between threads or use read-only data where "
         "possible"});
  }

  return suggestions;
}

std::vector<OptimizationSuggestion>
OptimizationSuggester::analyze(const std::vector<SourceStats> &hot_lines,
                               const CacheStats &l1_stats,
                               const CacheStats &l2_stats) {

  std::vector<OptimizationSuggestion> suggestions;

  for (const auto &line : hot_lines) {
    if (line.miss_rate() > 0.5 && line.misses > 100) {
      std::string loc = line.file + ":" + std::to_string(line.line);

      suggestions.push_back({
          "high_miss_rate",
          line.miss_rate() > 0.8 ? "high" : "medium",
          loc,
          "High cache miss rate (" +
              std::to_string(static_cast<int>(line.miss_rate() * 100)) +
              "%) at this location",
          "Consider improving data locality or prefetching"});
    }
  }

  if (l1_stats.miss_rate() > 0.3) {
    suggestions.push_back(
        {"poor_locality",
         "medium",
         "overall",
         "L1 cache hit rate is low (" +
             std::to_string(static_cast<int>(l1_stats.hit_rate() * 100)) +
             "%)",
         "Review loop structure and data access patterns"});
  }

  return suggestions;
}
