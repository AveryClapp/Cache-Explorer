# Contributing to Hardware Explorer

Follow the [quick start](docs/QUICK_START.md) to install dependencies and run
your checkout. The GitHub repository and legacy command names still use Cache
Explorer. Use synthetic inputs in public reports. For sensitive issues follow
the [security policy](SECURITY.md) or [code of conduct](CODE_OF_CONDUCT.md).

## Repository map

| Area | Implementation | Checks |
| --- | --- | --- |
| Source instrumentation | `backend/llvm-pass`, `backend/runtime` | CTest and CLI integration |
| CPU models | `backend/cache-simulator` | CTest, profiles and workloads |
| CLI and orchestration | `backend/scripts`, `backend/server` | Integration and Node tests |
| UI and latency analysis | `frontend/src` | TypeScript, lint, browser smoke |
| Editor integration | `vscode-extension/src` | Extension compile and lint |

## Development Workflow

1. Fork the repository.
2. Create a branch from `main`.
3. Keep changes focused on one behavior or cleanup area.
4. Add or update tests for behavior changes.
5. Run the smallest useful verification set locally.
6. Open a pull request with the template filled out.

Use Conventional Commits for commit messages:

```text
feat: add ARM cache profile
fix: preserve timeout diagnostics
docs: clarify calibration evidence packets
test: add browser smoke for share round trip
chore: update release metadata
```

## Verification Tiers

Run the tier that matches your change. More is welcome, but avoid heavy local
stress unless the PR explicitly needs it.

### Docs and Metadata

```bash
git diff --check
python3 scripts/check-repository.py
ruby -e 'require "yaml"; Dir[".github/**/*.yml"].each { |f| YAML.load_file(f) }; puts "yaml ok"'
```

### Frontend

Follow the [interface guidelines](docs/DESIGN.md). Check both themes and a narrow
viewport. Build before browser checks because the smoke tests use the built app.

```bash
cd frontend
npm ci
npm run lint
npm run paths:check
node scripts/check-result-quality.mjs
npm run build
npm run bundle:check
npm run tokens:check
npm run diagnostics:check
npm run smoke:ui
npm run visual:check
```

### Backend Server

```bash
cd backend/server
npm ci
npm test
```

### Calibration Packets

```bash
./backend/scripts/cache-explore calibration
./backend/scripts/cache-explore calibration --json
```

### Native Simulator and Integration Tests

```bash
./scripts/build.sh
ctest --test-dir build --output-on-failure --no-tests=error
bash tests/integration/test-compiler-wrappers.sh
```

CI runs broader native, integration, workload, frontend, Docker, release, and
dashboard checks.

## Safety and Performance

Cache Explorer can execute user-provided code locally. Contributions that touch
execution paths, sandboxing, compilation, subprocess management, or temporary
files must preserve the safety model:

- Keep public/untrusted execution behind sandbox-aware code paths.
- Preserve bounded timeouts and resource cleanup.
- Do not add stress workloads to default verification.
- Keep stress and long empirical sweeps opt-in and documented.
- Prefer mocked browser and metadata checks when validating UI workflows.

If a change can affect laptop load, thermal behavior, or long-running compile
loops, call that out in the PR.

## Hardware Claims

Hardware profiles should be honest about what is known.

- Use `calibrated` only when there is Level 2 or better evidence for that
  subsystem.
- Use `modeled` for fields consumed directly by the simulator.
- Use `estimated` for directional analytical model inputs.
- Use `metadata-only` for profile facts that do not affect results.
- Use `unsupported` when the engine does not model the behavior.

See:

- [Hardware Model Contract](docs/HARDWARE_MODEL_CONTRACT.md)
- [Calibration Roadmap](docs/CALIBRATION_ROADMAP.md)
- [How to Read Results](docs/HOW_TO_READ_RESULTS.md)

## Code Style

### C++ and C

- Follow the existing style in the touched module.
- Prefer clear ownership and deterministic tests.
- Keep simulator behavior covered by unit or golden-kernel tests.
- Use CMake/Ninja paths already present in the repo.

### TypeScript and React

- Prefer existing components and CSS tokens.
- Keep dense engineering workflows scan-friendly.
- Use accessible names for icon-only or ambiguous controls.
- Avoid adding new design systems or large dependencies without a strong reason.

### General

- Do not commit generated build outputs, local databases, or `.env` files.
- Keep docs and comments precise about caveats.
- Do not add `Co-Authored-By` lines to commits.

## Reporting Bugs

Use the bug report issue form. Include:

- Exact command or UI path.
- OS, LLVM/Clang version, Node version, browser, and hardware profile.
- Whether the run used sandbox, direct local execution, Docker, or CI.
- The smallest code sample that reproduces the issue.
- Result fidelity/provenance details if the issue is accuracy-related.

## Security Reports

Do not open a public issue for vulnerabilities. See [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the MIT
License.
