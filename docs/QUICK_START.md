# Quick start

Use the instructions from the same branch or release as the code you run.
For a first checkout, clone the repository and enter its root.

```bash
git clone https://github.com/AveryClapp/Cache-Explorer.git
cd Cache-Explorer
```

## Native prerequisites

Use CMake 3.20+, Ninja, and matching **upstream** LLVM and Clang versions
17–21. Use Node.js 22.12+ for CLI JSON output and the web app (CI also tests Node
20.19.x). The web app requires npm. Install Python 3.9+ for repository checks
and building native dependencies. Chromium is the primary browser for UI tests.

### macOS

Install the Xcode Command Line Tools and Homebrew, then run

```bash
brew install llvm@21 cmake ninja node
export PATH="$(brew --prefix llvm@21)/bin:$PATH"
export SDKROOT="$(xcrun --show-sdk-path)"
```

Apple Clang cannot load the upstream LLVM pass. Check that `clang --version`
and `llvm-config --version` select the same upstream major release.

### Ubuntu 24.04

Install Node and npm separately. For the native tools, run

```bash
sudo apt-get update
sudo apt-get install build-essential python3 llvm-18-dev clang-18 lld-18 cmake ninja-build
export PATH="/usr/lib/llvm-18/bin:$PATH"
```

## Web app

The local server executes submitted programs directly. Keep it on loopback
and use code you trust. Start with an in-memory server database.

```bash
HARDWARE_EXPLORER_EPHEMERAL=1 ./scripts/dev.sh
```

The script builds missing native artifacts, installs missing dependencies
from the npm lockfiles and prints the frontend and backend URLs. Open the
frontend, usually [localhost on port 5173](http://127.0.0.1:5173). Run the
default example and select a hot line. Stop both processes with Ctrl+C.

For persistent local shares, omit the ephemeral setting. The default database
is `~/.hardware-explorer/cache-explorer.db`. Set `HARDWARE_EXPLORER_DATA_DIR`
to reuse a private directory. Old links and databases are not migrated
automatically. Sharing sends workspace contents to the server after confirmation.
Browser settings, saved baselines and downloads can persist across restarts.

## CLI only

For C/C++ analysis, build from the root with the native prerequisites.
The build command also refreshes native artifacts after source edits.

```bash
./scripts/build.sh Release
ctest --test-dir build --output-on-failure --no-tests=error
./backend/scripts/hardware-explore examples/demo-good.c --config educational --json
```

The CLI runs the supplied program. Progress goes to standard error, so you
can redirect JSON to a file. The legacy `cache-explore` name still works.
Use `./backend/scripts/hardware-explore --help` for compiler and tracing flags.
For prebuilt LLVM passes see the [release runbook](RELEASE_INSTALL_RUNBOOK.md).
The download helper checks the release checksum manifest.

## Docker Compose

With Docker and Compose installed, run `docker compose up --build` from the
repository root and open [localhost on port 8080](http://localhost:8080).
Check `docker compose ps` or the [health endpoint](http://localhost:8080/health)
and stop the stack with `docker compose down`. This is a local preview.
Read [deployment readiness](DEPLOYMENT_READINESS.md) before hosting it.

## Troubleshooting

- After the web app has installed dependencies, run `./scripts/doctor.sh` to check compiler, plugin, simulator and server compatibility.
- If a dependency lockfile changed, run `npm ci` in the affected package directory.
- If the plugin cannot load, check `command -v clang` and `llvm-config --cmakedir`, then rebuild with the matching toolchain.
- A first install, Docker build or pass download needs network access. Once installed, local source analysis works offline.

Continue to the [user guide](USER_GUIDE.md), [contributor checks](../CONTRIBUTING.md) or [support](../SUPPORT.md).

### Incremental replay for trusted local runs

```bash
backend/scripts/cache-explore examples/matrix_row.c --json --incremental
python3 tests/integration/check-incremental.py
python3 tests/integration/check-replay-pair.py
```

This opt-in mode still compiles and executes the program. It reuses the simulator
output only for a byte-identical ordered trace, simulator binary and argument
list. Address randomization and scheduling differences can prevent hits.
The reader checks the stored report checksum and skips non-private or non-regular slots.
On a hit stderr includes `Incremental replay hit`. A changed function can change
the cache state of every subsequent function, so this disk cache replays changed traces in full.

To reuse part of two different captures, run
`backend/scripts/cache-explore replay-pair before.trace after.trace --config educational`.
This compares complete text records in order, including headers, addresses,
source locations, function IDs and branch outcomes. Formatting changes can
shorten the shared prefix. The simulator copies its state at the first
difference and processes both tails independently, including any identical
functions downstream. The JSON includes both full reports, `sharedPrefixEvents`
and the combined `replayedEvents`. This mode holds up to two simulator states
and does not write a replay cache. Use complete single-thread text traces with
a final matching end marker, at least one event and deterministic eviction.
Supply unsampled input. The pair reports `samplingCoverage` as `unknown` if
either capture lacks sampling metadata, as is the case for legacy traces.

The cache holds 16 reports of at most 2 MiB each and one staging file under
`~/.cache/cache-explorer/replays/hardware-explorer-replay-v1`. Reports can include local paths and addresses.
Use a private directory via `HARDWARE_EXPLORER_REPLAY_DIR` to isolate projects.
Traces spool to temporary storage (up to 256 MiB). Larger traces bypass reuse.
Streaming, sampling and segment caching are incompatible with this option.

Incremental mode accepts C/C++ only. Results live under a private
`hardware-explorer-replay-v1` child of the configured cache directory.
Files in the parent directory are left untouched.

### Inspect an edit

Run `backend/scripts/cache-explore examples/matrix_col.c --json --functions`
with a local build of the LLVM plugin. `functionSummary` groups tagged data
demands by optimized enclosing function, including sites outside the
24-line summary. An inlined access belongs to its optimized caller.
Transitions follow consecutive demands within that function, across
source lines and invocations. Their order is same line, forward, reverse,
repeated stride and other. `unmatched` counts demands without a matching
tag, for example from an uninstrumented module using runtime hooks. If attribution is unavailable,
`available` is false and only names and fingerprints are returned.
Build the pass, runtime and simulator together. A tagged executable requires
the corresponding runtime at link time. Text traces preserve whitespace
in source locations using an `E1` suffix for percent-escaped paths. The
runtime supports 4,095 distinct source names, up to 4,095 bytes each
and 1 MiB combined. Additional paths appear as `?` while function tags
remain available independently.

`--incremental` also emits these IR fingerprints. Compare `ir` across builds
with the same toolchain to investigate changes. Debug metadata and inlining
can change a fingerprint. An unchanged body can still see different inputs,
cache contents or predictor history. Only identical ordered traces with
matching simulator identity and options can reuse a full report. The
optional function map is omitted above 48 KiB.
