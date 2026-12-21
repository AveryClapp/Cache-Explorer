#include "include/PipelineModel.hpp"

#include <algorithm>

int PipelineModel::exposed_data_penalty(int access_latency) const {
  // Latency beyond an L1 hit is the stall source; the rest is pipelined.
  int penalty = access_latency - cfg_.latency.l1_hit;
  if (penalty <= 0)
    return 0;
  // The OoO window hides up to rob_drain cycles of it.
  int exposed = std::max(0, penalty - cfg_.hideable_cycles());
  const int overlap = std::max(1, cfg_.assumed_mlp);
  return (exposed + overlap - 1) / overlap;
}

uint64_t PipelineModel::on_data_access(bool l1_hit, bool l2_hit, bool l3_hit) {
  if (l1_hit)
    return 0; // hidden in the base pipeline
  uint64_t stall = 0;
  if (l2_hit) {
    stall = exposed_data_penalty(cfg_.latency.l2_hit);
    stats_.l2_stall_cycles += stall;
  } else if (l3_hit) {
    stall = exposed_data_penalty(cfg_.latency.l3_hit);
    stats_.l3_stall_cycles += stall;
  } else {
    stall = exposed_data_penalty(cfg_.latency.memory);
    stats_.dram_stall_cycles += stall;
  }
  return stall;
}

uint64_t PipelineModel::on_inst_fetch(bool l1_hit, bool l2_hit, bool l3_hit,
                                      uint32_t instr_count) {
  stats_.instructions += instr_count;
  if (l1_hit)
    return 0; // front end keeps up
  // Front-end misses stall fetch and are not hidden by the OoO backend.
  int latency = l2_hit ? cfg_.latency.l2_hit
                       : (l3_hit ? cfg_.latency.l3_hit : cfg_.latency.memory);
  uint64_t stall = std::max(0, latency - cfg_.latency.l1_hit);
  stats_.frontend_stall_cycles += stall;
  return stall;
}

uint64_t PipelineModel::on_branch(bool mispredicted) {
  if (!mispredicted)
    return 0;
  stats_.branch_stall_cycles += cfg_.branch_mispredict_penalty;
  return cfg_.branch_mispredict_penalty;
}

PipelineStats PipelineModel::finish() const {
  auto result = stats_;
  // Round partial issue groups up, without adding to the instruction count.
  const auto width = std::max(1, cfg_.issue_width);
  result.base_cycles = result.instructions / width + (result.instructions % width != 0);
  return result;
}
