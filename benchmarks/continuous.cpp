// Offline benchmark only. Reopen the same bounded, generated chunk without
// resetting processor state. The product CLI retains its normal input limits.
#include "include/ArgParser.hpp"
#include "include/TraceBatch.hpp"
#include "include/TraceParser.hpp"
#include "include/TraceProcessor.hpp"
#include <fstream>
#include <iostream>

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  TraceProcessor cpu(ArgParser::get_preset_config("educational"));
  size_t events = 0;
  for (int i = 0; i < 100; ++i) {
    std::ifstream input(argv[1]);
    if (!input) return 2;
    TraceParser parser;
    TraceBatch chunk;
    while (auto row = parser.next(input)) {
      if (!row->event || chunk.size() >= 1000000) return 2;
      const auto &e = *row->event;
      if (e.thread_id != 1 || e.size != 8 || e.is_branch || e.is_icache) return 2;
      chunk.append(e);
    }
    if (chunk.empty() || input.bad()) return 2;
    events += chunk.size();
    cpu.drain(chunk);
  }
  const auto stats = cpu.get_stats().l1d;
  std::cout << "{\"events\":" << events << ",\"levels\":{\"l1d\":{\"hits\":"
            << stats.hits << ",\"misses\":" << stats.misses << "}}}\n";
}
