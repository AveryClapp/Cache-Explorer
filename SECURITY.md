# Security Policy

Hardware Explorer Preview (formerly Cache Explorer) compiles and may execute
local source code. Please treat
sandboxing, subprocess execution, temporary files, release artifacts, and
downloaded binaries as security-sensitive areas.

Direct execution is for trusted local use only. A hosted deployment must set
`HARDWARE_EXPLORER_DEPLOYMENT_MODE=hosted` and
`HARDWARE_EXPLORER_ENABLE_SANDBOX=1`; startup is refused if the sandbox image or
Docker daemon is unavailable. Comparison and experiment endpoints are not
offered in hosted sandbox mode yet. Workload verification is local only.
Use `HARDWARE_EXPLORER_SANDBOX_IMAGE` to select an approved, locally loaded
image by digest. The server resolves the image ID once at startup, never
pulls during a request, and refuses new work after an unconfirmed cancellation
until the container is gone. Inspect the logged container name on the Docker
host and restore daemon access before retrying. The service reports HTTP 503
while cleanup is unconfirmed. A retry triggers another bounded cleanup check.
Creation and execution are separate. A cancelled creation cannot launch the
program. If Docker never acknowledges creation, absence alone cannot clear
the block. Verify the daemon has settled and inspect the runner label before
restarting the server.

Assign a stable, unique `HARDWARE_EXPLORER_RUNNER_ID` per replica sharing a
Docker host (default `default`). The server refuses to start if jobs with the
same label remain. Wait for automatic removal or inspect them on the host
before restarting. Drain older, unlabeled versions before upgrading.

## Supported Versions

Security fixes target:

- The current `main` branch.
- The latest published release when a practical patch release is possible.

Older releases are best-effort only.

## Reporting a Vulnerability

Please do not report security vulnerabilities in public issues, pull requests,
or discussions.

Use the [private vulnerability report form](https://github.com/AveryClapp/Cache-Explorer/security/advisories/new).
If you cannot use the form,
[request a private channel](https://github.com/AveryClapp/Cache-Explorer/issues/new?template=contact.yml)
with no details. The request itself is public. Wait for a maintainer to provide
a private channel before sending any information about the issue.

In private, include affected versions, impact and a minimal reproduction.

You should receive an initial response within 7 days. If the report is valid,
maintainers will coordinate a fix, release notes, and any needed credit.

## Scope

In scope:

- Escaping the intended sandbox or execution boundary.
- Arbitrary file read/write through submitted source, archives, paths, or
  filenames.
- Command injection in compile, run, workload, calibration, Docker, or release
  scripts.
- Unsafe handling of downloaded LLVM pass binaries or checksums.
- Denial-of-service behavior that bypasses documented limits.
- Cross-site scripting or unsafe share-state handling in the frontend.

Out of scope:

- Running intentionally untrusted code in direct local development mode.
- Resource-heavy workloads when stress mode or large event limits were
  explicitly requested.
- Vulnerabilities in unsupported local toolchains outside Hardware Explorer's
  control.

## Safe Disclosure

Please give maintainers reasonable time to ship a fix before public disclosure.
Reports that include a patch or minimized reproduction are especially helpful.
