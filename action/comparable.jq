# Input is one candidate or a candidate and a baseline, slurped with -s.
def signature:
  [.profile.id, .cacheConfig, .provenance.source.language,
   .provenance.source.optLevel, .provenance.fidelity,
   (.multicore // false), (.cores // 1), (.subsystems.topology.activeCores // 1),
   (.provenance.source.defines // []), (.provenance.source.includes // []),
   .provenance.toolchain.compiler.version];
length == $expected and
all(.[];
  (.profile.id | type == "string" and length > 0) and
  (.cacheConfig.l1d | type == "object") and
  (.provenance.source.language | type == "string") and
  (.provenance.source.optLevel | type == "string") and
  (.provenance.fidelity | .trace == "full" and .sampleRate == 1 and .cacheSegments == false)
) and (map(signature) | unique | length == 1)
