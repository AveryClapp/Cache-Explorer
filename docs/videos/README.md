# Captioned walkthroughs

The five 24-second clips have four chapters each. Create WebVTT tracks
locally with `python3 docs/videos/render-local.py ./explorer-clips`
using FFprobe. Serve the generated player with
`python3 -m http.server 8082 --bind 127.0.0.1 --directory ./explorer-clips`.
Open `http://127.0.0.1:8082/` to use the caption tracks, thumbnails,
chapter links and transcripts. On macOS, add `--narrate` to preview each cut with
synthesized speech, timed captions and the original video. This uses
`say` and FFmpeg. Use a new directory in a trusted existing folder for each preview. The renderer refuses to overwrite a previous export.

## [Getting started](start.mp4)

- [0:00](start.mp4#t=0) Start the local app with ./scripts/dev.sh and open the printed URL. Run only code you trust.
- [0:06](start.mp4#t=6) Choose an example. Column-Major Matrix walks down columns in a row-major array.
- [0:12](start.mp4#t=12) Check the trace coverage first. Hot lines ranks source locations by the selected event.
- [0:18](start.mp4#t=18) Rank by L1 misses and select a row. Compare its gutter count with total L1 data misses.

## [Matrix blocking](matrix.mp4)

- [0:00](matrix.mp4#t=0) Open Cache Blocking. Use N = 16 and BLOCK = 4 for a small, complete trace.
- [0:06](matrix.mp4#t=6) Set RUN_BLOCKED to 1 in B. Keep the input size, CPU and compiler flags identical.
- [0:12](matrix.mp4#t=12) Read B minus A. A drop in misses need not mean a drop in estimated cycles.
- [0:18](matrix.mp4#t=18) Try another tile size that divides N. Check the checksum and measure native time separately.

## [False sharing](sharing.mp4)

- [0:00](sharing.mp4#t=0) Open examples/false_sharing.c. Set ITERATIONS to 64 to keep the trace short.
- [0:06](sharing.mp4#t=6) Define RUN_PADDED in B to move the counters to separate lines. Keep A packed.
- [0:12](sharing.mp4#t=12) Read each report separately. Multicore traces have no cycle estimate.
- [0:18](sharing.mp4#t=18) Inspect false sharing and the offsets. Rerun to check sensitivity to thread scheduling.

## [Comparing two runs](split.mp4)

- [0:00](split.mp4#t=0) Select Split to copy the current code and compiler settings into B.
- [0:06](split.mp4#t=6) Change only the optimization level for B. A keeps its original settings.
- [0:12](split.mp4#t=12) Read B minus A. A drop in misses need not mean a drop in estimated cycles.
- [0:18](split.mp4#t=18) Select Report A or B before downloading its counters. Keep both reports with the source.

## [Hardware presets](profiles.mp4)

- [0:00](profiles.mp4#t=0) Start with Educational to make conflicts easy to see in small examples.
- [0:06](profiles.mp4#t=6) Select a vendor profile to inspect its cache sizes and model assumptions.
- [0:12](profiles.mp4#t=12) Check which fields drive simulation. A profile name alone is not proof of hardware accuracy.
- [0:18](profiles.mp4#t=18) Use Split to hold the code constant. Validate the result on the physical CPU before tuning for it.
