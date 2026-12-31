# Hardware Explorer user guide

Start with the [quick start](QUICK_START.md). The local compiler runs your
program directly. Use a small, deterministic example that you trust.

## Previously instrumented binaries

Use `cache-explore run --json ./program`. Rebuild older binaries with the
current runtime when possible. For trusted binaries linked with the older
stdout-only runtime, use `cache-explore run --legacy-stdout --json ./program`.
In this mode, ordinary output resembling trace records can affect results.
The Unix Pin wrapper accepts `--max` from 1 through 2,000,000 events.

## Find a hot line

1. Open **Analyze** and keep the default matrix example, or choose **Examples** in the editor tab bar.
2. Select the profile beside **Run analysis**. **Run setup** opens in the analysis pane. Choose a CPU profile, optimization level, prefetch policy, sample rate and event limit. Select **Done** or press Escape to return. Your choices take effect immediately.
3. Select **Run analysis** or press Ctrl+Enter (⌘Enter on macOS). On phones the results pane opens automatically.
4. Read the summary. Check for partial traces, sampling and missing evidence before interpreting a change.
5. Under **Hot lines**, change **Rank by**. The gutter follows the selected metric. Select a row to jump to the source. A missing metric means this run did not provide it.
6. Select **Show hierarchy** under **Cache traffic** to inspect each level. Expand **CPU execution**, **Source attribution**, **Memory behavior**, **Cache and timing** or **Hardware model** for supporting evidence when available. Open **Run details** for provenance and reproduction settings.

Before running, inspect the issue width, reorder window, branch predictor and DRAM latency in **Processor model**. Select a cache level to see its set
count, associativity and line size. The drawing is schematic. For custom
caches, the capacity divided by the line size and number of ways must be
a power of two.

On desktop, drag the divider between the editor and results or focus it and
use the left and right arrow keys. Double-click it or press Enter to reset.

If compilation fails, select the filename and line number in the diagnostic
to jump to the relevant source tab. Expand **Compiler output** for the raw log.

Press Ctrl+K (⌘K on macOS) for commands and examples. If optimized code has
unexpected source attribution, check compiler flags and try a lower optimization
level to investigate. Recheck the final version with production flags.

## Compare runs

| Goal | Steps |
| --- | --- |
| Compare an edit | Use the arrow next to **Run analysis** to set the current result as baseline. Edit and rerun. Use the same menu to stop comparing, replace the baseline or clear it. |
| Compare CPU models | Open **More → Across CPUs**, choose **Edit CPUs**, select profiles, then run the comparison. Changing the selection invalidates the displayed results. |
| Compare implementations | Choose **Split** in the Analyze editor. Both panes start with your files. Edit either copy, select the CPU and optimization level above each pane, then choose **Run both**. |
| Change a hardware parameter | Open [Hardware Lab](HARDWARE_LAB.md) under **More**. Run a baseline and scenario from the same source and change one parameter at a time. |
| Check measured timings | Use [More → Latency](LATENCY.md) with paired event timings from repeated runs. Use **Try example** for synthetic input. |

**Split** keeps your current source and settings in A and clones them into B.
For example, reverse the loop order in B and press Ctrl+Enter or ⌘+Enter.
Both runs use the same prefetch, compiler, trace and simulation settings.
You can select a different CPU or optimization level above each editor.
For custom caches, choose **Custom** on either side and open run setup for
that side. A and B keep separate cache sizes and associativity.

For Rust, the LLVM version in `rustc -vV` should match the LLVM tools used
by the simulator. With rustup’s default compiler, the local runner prefers
an installed native toolchain with that LLVM major. Set `RUSTUP_TOOLCHAIN`
to pin a specific compiler before starting the server.

The table shows B minus A. Focus either editor or select **Report A** or
**Report B** to inspect the corresponding source lines and full report. Cycle counts are model
estimates. Verify that both programs still produce equivalent output.

In a narrow editor, choose **Edit A** or **Edit B** to switch sources.
**Close split** keeps A. Copy any B edits you want to keep before closing.

**Compare workload** in the workload catalog keeps each workload’s saved
builds together. Shared build definitions reopen under **More → Saved builds**.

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
**Upload expiring summary** sends numbered metrics and settings only. The
server defaults to 30 days, configurable with `HARDWARE_EXPLORER_SHARE_MAX_AGE_DAYS`.
Storage quotas can evict links sooner. To delete a server link, use **More → Manage shared links**
on the creating page before refreshing, or search the command palette for
**Revoke shared link**. Check the last six characters. Only that page has
the deletion token. Existing copies and embedded report links remain readable.

For interpretation and examples see [How to read results](HOW_TO_READ_RESULTS.md),
[optimization patterns](OPTIMIZATION_PATTERNS.md) and the
[hardware model contract](HARDWARE_MODEL_CONTRACT.md).

## Automation and integrations

- [CMake integration](CMAKE_INTEGRATION.md) covers projects with existing builds.
- The [GitHub Action](../action/action.yml) executes code directly on its runner and requires `allow-direct-execution: true`. Use only trusted source. Never enable this for unreviewed pull-request code.
  The action requires a complete trace with L1 data accesses. For regression
  checks, supply a baseline JSON file from a complete run with the current runtime.
- [Windows IA-32 capture](../backend/pin-tool/README.md) records an existing binary. Use **More → Binary profiles** to inspect a supported export. See the [integration guide](../integrations/README.md) for symbol and decompiler workflows.

For help see [Support](../SUPPORT.md).

### Comparing more than two runs

After running, open **Export → Compare & share**. Save the selected report
with a short label, change the program or settings and run again. Save up to
six summaries in this browser. Check the saved runs you want in the table
and exports. Each time you reopen the report, only the active runs are included.
Choose a **Reference** to place it first and recalculate changes in every
format. Use **Remove reference** to delete one saved summary.

The **Estimated cycles in save order** chart keeps your selected summaries in
the order you saved them, followed by the active runs. Switching the reference
leaves this chart in place. Partial runs have no bar. In baseline mode, check **Baseline**
to include it alongside the current result.

**Copy report link** puts the comparison summaries in the URL fragment.
It does not upload the program, require sign-in or expire. Treat the link as
public, including any labels you typed. A recipient sees a static, unverified
summary without running the program. **Clear saved runs** clears local history
only. Links and Markdown use numbers for saved runs by default. Uncheck
**Replace run names with numbers** to include their labels. Settings and metrics remain visible. **Print / PDF** opens
the browser print dialog. Choose Save as PDF or download standalone HTML.

For a fresh split, select **Include source changes and hot lines** to add a
local HTML and print appendix. It shows the full span between the first and last change
in each modified file. Treat that HTML and any PDF made from it as source code.
Links, saved summaries, CSV and Markdown exclude this appendix.
