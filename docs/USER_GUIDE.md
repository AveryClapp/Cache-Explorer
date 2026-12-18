# Hardware Explorer user guide

Start with the [quick start](QUICK_START.md). The local compiler runs your
program directly. Use a small, deterministic example that you trust.

## Find a hot line

1. Open **Analyze** and keep the default matrix example, or choose **Examples** in the editor tab bar on desktop.
2. Open the profile button beside **Run analysis**. Choose a CPU profile, optimization level, prefetch policy, sample rate and event limit. For a first comparison keep the inputs and all settings fixed.
3. Select **Run analysis** or press Ctrl+Enter (⌘Enter on macOS). On phones the results pane opens automatically.
4. Read the summary. Check for partial traces, sampling and missing evidence before interpreting a change.
5. Under **Hot lines**, change **Rank by**. The gutter follows the selected metric. Select a row to jump to the source. A missing metric means this run did not provide it.
6. Open **More detail** for cache hierarchy, timing and model details. Open **Run details** for provenance and reproduction settings.

Press Ctrl+K (⌘K on macOS) for commands and examples. If optimized code has
unexpected source attribution, check compiler flags and try a lower optimization
level to investigate. Recheck the final version with production flags.

## Compare runs

| Goal | Steps |
| --- | --- |
| Compare an edit | Use the arrow next to **Run analysis** to set the current result as baseline. Edit and rerun. Use the same menu to stop comparing, replace the baseline or clear it. |
| Compare CPU models | Open **Compare → Across CPUs**, choose **Edit CPUs**, select profiles, then run the comparison. Changing the selection invalidates the displayed results. |
| Compare implementations | Open **Compare → Code variants**. Apply a template or open a workload from **More → Workloads**. **Edit CPUs** controls the same set as Across CPUs. |
| Change a hardware parameter | Open [Hardware Lab](HARDWARE_LAB.md) under Compare. Run a baseline and scenario from the same source and change one parameter at a time. |
| Check measured timings | Use [Compare → Latency](LATENCY.md) with paired event timings from repeated runs. Use **Try example** for synthetic input. |

For editable variants, enter one per line. The first is the baseline. For
example, with source that uses `#ifdef RUN_TILED`, enter

```text
direct
tiled:RUN_TILED=1
```

Each variant has a name and optional comma-separated preprocessor definitions
after the colon. Workloads with per-variant source or settings keep their own
read-only variant list. **Change template** lets you replace the workload.

## Interpret and reproduce a result

Hit rates are local to each cache level. A lower L2 hit rate can accompany
fewer total memory accesses. Compare absolute misses and examine the same
source lines in both runs. Summed memory latency and estimated execution
cycles answer different questions.

**CPU profiles** documents modeling assumptions. Treat uncalibrated estimates
as directional. Changing the event limit or sampling can change the work being
compared. A trace that ends early cannot establish a full-program improvement.

Use **Export** for local JSON or CSV. Review files for private paths and source
before distributing them. A shared workspace sends source and settings to the
configured server. Anyone with the link may be able to read them.

For interpretation and examples see [How to read results](HOW_TO_READ_RESULTS.md),
[optimization patterns](OPTIMIZATION_PATTERNS.md) and the
[hardware model contract](HARDWARE_MODEL_CONTRACT.md).

## Automation and integrations

- [CMake integration](CMAKE_INTEGRATION.md) covers projects with existing builds.
- The [GitHub Action](../action/action.yml) executes code directly on its runner and requires `allow-direct-execution: true`. Use only trusted source. Never enable this for unreviewed pull-request code.
- [Windows IA-32 capture](../backend/pin-tool/README.md) records an existing binary. Use **More → Binary profiles** to inspect a supported export. See the [integration guide](../integrations/README.md) for symbol and decompiler workflows.

For help see [Support](../SUPPORT.md).
