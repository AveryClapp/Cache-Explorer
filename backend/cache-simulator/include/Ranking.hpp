#pragma once

#include <algorithm>
#include <cstddef>
#include <tuple>
#include <type_traits>
#include <vector>

namespace ranking {

struct AllRows {
  template<class Row> bool operator()(const Row &) const { return true; }
};

// Keep the worst retained item at the front, so a losing row takes one
// comparison. References are valid only while the source table is alive.
template<class Table, class Better, class Eligible = AllRows>
auto top(const Table &table, size_t limit, Better better, Eligible eligible = {}) {
  using Row = std::decay_t<decltype(table.begin()->second)>;
  std::vector<const Row *> best;
  if (!limit) return best;
  best.reserve(std::min(limit, table.size()));
  const auto order = [&](auto a, auto b) { return better(*a, *b); };
  for (const auto &[key, row] : table) {
    if (!eligible(row)) continue;
    if (best.size() == limit) {
      if (!better(row, *best.front())) continue;
      std::pop_heap(best.begin(), best.end(), order);
      best.pop_back();
    }
    best.push_back(&row);
    std::push_heap(best.begin(), best.end(), order);
  }
  std::sort_heap(best.begin(), best.end(), order);
  return best;
}

template<class Row>
std::vector<Row> copy(const std::vector<const Row *> &rows) {
  std::vector<Row> result;
  result.reserve(rows.size());
  for (auto *row : rows) result.push_back(*row);
  return result;
}

template<class Metric>
auto by_source(Metric metric) {
  return [metric](const auto &a, const auto &b) {
    const auto x = metric(a), y = metric(b);
    return x != y ? x > y : std::tie(a.file, a.line) < std::tie(b.file, b.line);
  };
}

template<class Table, class Metric>
auto positive(const Table &table, size_t limit, Metric metric) {
  return top(table, limit, by_source(metric), [metric](const auto &row) { return metric(row) > 0; });
}

inline const auto by_misses = by_source([](const auto &row) { return row.misses; });

} // namespace ranking
