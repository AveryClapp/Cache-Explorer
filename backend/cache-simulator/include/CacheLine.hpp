#pragma once

#include <cstdint>

#include "CoherenceState.hpp"

struct CacheLine {
  uint64_t tag = 0;
  // Even 2M two-sided copies at 262144 lines per side need only 40
  // counter bits before secondary traffic. Keep the full address tag.
  uint64_t lru_time : 56;
  CoherenceState coherence_state : 3;
  uint8_t rrip_value : 2;
  bool valid : 1;
  bool dirty : 1;

  CacheLine() : lru_time(0), coherence_state(CoherenceState::Invalid),
                rrip_value(3), valid(false), dirty(false) {}

  void reset() { *this = {}; }
};

// Bit-field layout is compiler dependent. Never serialize this representation.
static_assert(sizeof(CacheLine) <= 24);
