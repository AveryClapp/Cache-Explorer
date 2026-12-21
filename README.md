# Hardware Explorer Preview

[![CI](https://github.com/AveryClapp/Cache-Explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/AveryClapp/Cache-Explorer/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/AveryClapp/Cache-Explorer)](https://github.com/AveryClapp/Cache-Explorer/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Hardware Explorer shows which lines of C or C++ code cause cache misses and
estimated stalls. Run a program, change one thing, and compare the results
beside your source. The repository and the original CLI retain the Cache
Explorer name.

![Source lines ranked by estimated stall cycles in Hardware Explorer](assets/hardware-explorer-preview.png)

[Watch the 49-second Cache Explorer demo](assets/demo-vid.mp4) · Recorded with the original interface.

[Five short captioned walkthroughs](docs/videos/README.md) ·
[Measured examples from the simulator](docs/case-studies/README.md) ·
[Compare tools and check Windows x86 support](docs/CHOOSING_A_PROFILER.md)

<details>
<summary>Preview the five walkthroughs</summary>

[![Getting started](docs/videos/start.jpg)](docs/videos/start.mp4) [![Blocking](docs/videos/matrix.jpg)](docs/videos/matrix.mp4) [![Compare code](docs/videos/split.jpg)](docs/videos/split.mp4) [![False sharing](docs/videos/sharing.jpg)](docs/videos/sharing.mp4) [![CPU profiles](docs/videos/profiles.jpg)](docs/videos/profiles.mp4)

</details>

## Run locally

Install LLVM and Clang, CMake, Ninja and Node.js using the
[quick start](docs/QUICK_START.md). From the root of this checkout, run

```bash
HARDWARE_EXPLORER_EPHEMERAL=1 ./scripts/dev.sh
```

Open the printed URL and select **Run analysis**. Try the row-major and
column-major examples with the same settings. Select a hot line to jump to
the corresponding memory access.

**Run only trusted source.** The development server compiles and executes
programs on your machine. Ephemeral mode keeps server-side cache entries and
shares in memory until shutdown. Browser storage and exported files are separate.
Read the [security policy](SECURITY.md) before deploying or handling other
people's code.

## Choose a workflow

| Question | Start here |
| --- | --- |
| Which line should I investigate? | [Analyze and rank hot lines](docs/USER_GUIDE.md) |
| What changed between two versions or CPU models? | [Compare](docs/USER_GUIDE.md#compare-runs) |
| Would a different cache size help? | [Hardware Lab](docs/HARDWARE_LAB.md) |
| Did measured tail latency regress? | [Paired replay and CI budgets](docs/LATENCY.md) |
| Can I profile my current file in VS Code? | [Install and use the local extension](vscode-extension/README.md) |
| Can I use this from an existing project? | [CMake integration](docs/CMAKE_INTEGRATION.md) or the [CLI](docs/QUICK_START.md#cli-only) |
| Can I inspect an existing Windows binary? | [Experimental IA-32 Pin capture](backend/pin-tool/README.md) and [binary integrations](integrations/README.md) |

## How much should I trust a result?

An LLVM pass instruments your program. The runtime records events and the
simulator models caches, TLBs, prefetching, coherence, branches and pipeline
stalls. Estimated cycles depend on model assumptions. Check the trace coverage,
sampling, compiler flags and model calibration before drawing conclusions.
Validate changes on the target machine with representative inputs.

The latency workflow reads paired measurements from a CSV file. These timings
are independent of the simulated cycle estimates.

- [Read results](docs/HOW_TO_READ_RESULTS.md) and explore [optimization patterns](docs/OPTIMIZATION_PATTERNS.md).
- Inspect the [model contract](docs/HARDWARE_MODEL_CONTRACT.md), [validation](docs/VALIDATION.md) and [calibration roadmap](docs/CALIBRATION_ROADMAP.md).
- Review [deployment readiness](docs/DEPLOYMENT_READINESS.md) and the [release runbook](docs/RELEASE_INSTALL_RUNBOOK.md).

## Contribute

See [Contributing](CONTRIBUTING.md) for the repository map and test commands.
For questions and bug reports, see [Support](SUPPORT.md). Use synthetic
examples and keep credentials, production traces and private source out of
public issues.

[Code of conduct](CODE_OF_CONDUCT.md) · [Governance](GOVERNANCE.md) ·
[Changelog](CHANGELOG.md) · [Citation](CITATION.cff)

Hardware Explorer is available under the [MIT license](LICENSE). The vendored
[PicoSHA2 license](backend/pin-tool/vendor/picosha2/LICENSE) accompanies its source.
