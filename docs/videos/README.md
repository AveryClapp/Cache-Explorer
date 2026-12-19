# Captioned walkthroughs

## [Getting started](start.mp4)

- Start the local app with ./scripts/dev.sh and open the printed URL. Run only code you trust.
- Choose an example. Column-Major Matrix walks down columns in a row-major array.
- Check the trace coverage first. Hot lines ranks source locations by the selected event.
- Rank by L1 misses and select a row. Compare its gutter count with total L1 data misses.

## [Matrix blocking](matrix.mp4)

- Open Cache Blocking. Use N = 16 and BLOCK = 4 for a small, complete trace.
- Set RUN_BLOCKED to 1 in B. Keep the input size, CPU and compiler flags identical.
- Read B minus A. A drop in misses need not mean a drop in estimated cycles.
- Try another tile size that divides N. Check the checksum and measure native time separately.

## [False sharing](sharing.mp4)

- Open examples/false_sharing.c. Set ITERATIONS to 64 to keep the trace short.
- Define RUN_PADDED in B to move the counters to separate lines. Keep A packed.
- Read each report separately. Multicore traces have no cycle estimate.
- Inspect false sharing and the offsets. Rerun to check sensitivity to thread scheduling.

## [Comparing two runs](split.mp4)

- Select Split to copy the current code and compiler settings into B.
- Change only the optimization level for B. A keeps its original settings.
- Read B minus A. A drop in misses need not mean a drop in estimated cycles.
- Select Report A or B before downloading its counters. Keep both reports with the source.

## [Hardware presets](profiles.mp4)

- Start with Educational to make conflicts easy to see in small examples.
- Select a vendor profile to inspect its cache sizes and model assumptions.
- Check which fields drive simulation. A profile name alone is not proof of hardware accuracy.
- Use Split to hold the code constant. Validate the result on the physical CPU before tuning for it.
