# Which tool answers your question?

| Question | Start here | Check before drawing conclusions |
|---|---|---|
| Which source line changes when I swap two loops or cache geometries? | Hardware Explorer, with **Split** and the same compiler settings on both sides | Keep trace coverage comparable. Report simulated events and estimated cycles separately from native time. |
| Did the binary execute fewer instructions? | [Cachegrind](https://valgrind.org/docs/manual/cg-manual.html) with debug information and `cg_annotate` | Instruction counts refer to that execution. Cache and branch simulation are optional. Do not equate its last-level model with a named CPU. |
| What did this Linux machine count during a native run? | [perf stat](https://man7.org/linux/man-pages/man1/perf-stat.1.html) with repeated runs | Use `perf list` to check available events. Verify counter scope and scaling. Generic cache misses are not automatically L1 data misses. |
| Where does time go on a supported Intel system? | [VTune Profiler](https://www.intel.com/content/www/us/en/developer/tools/oneapi/vtune-profiler.html) for hotspot and memory analysis | Record CPU, collection mode, permissions, symbols and input. Check whether collection was sampled. |
| Where does a supported AMD system spend time? | [AMD μProf](https://docs.amd.com/r/en-US/68658-uProf-getting-started-guide/AMD-uProf-Time-Sampling-Methods) for time sampling and call graphs | Use Hotspots to locate expensive stacks. A time sample is not a cache miss. Check event support before selecting a counter-based run. |

## A validation sequence

1. Run the same input on both versions and check their outputs. Profile the
   actual release optimization level with symbols. Keep the source revision,
   command, affinity and frequency policy with each result.
2. Use Split for a hypothesis. Read the counters first. If both runs hit the
   event cap they can still cover different fractions of work.
3. Build **uninstrumented** binaries. Repeat native measurements on the target
   machine. For a trusted Linux program, try
   `perf stat -r 7 -e cycles,instructions -- ./program`.
4. If counters and the simulator disagree, compare instructions and work
   performed before changing a cache parameter. A model cannot recover an
   unobserved thread schedule, frequency transition or hardware prefetch.

## Can I profile an old 32-bit Windows game?

Yes, experimentally. If you can rebuild the PE32 executable, use the
[Win32 clang-cl instructions](CMAKE_INTEGRATION.md#windows-x86-with-clang-cl-preview).
This uses built-in compiler instrumentation and the x86 runtime. If you have
only the executable, use the [local IA-32 Pin workflow](../backend/pin-tool/README.md)
on a supported machine. The two capture paths have different attribution limits.
See the [binary profiling specification](WINDOWS_X86_BINARY_PROFILING_SPEC.md)
before relying on symbol or line mappings. Protected software is unsupported.
The browser imports a saved report. It does not execute the game.
