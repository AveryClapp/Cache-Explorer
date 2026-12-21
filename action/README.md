# Trusted source comparison

The composite action executes the selected program directly. Use only for
code you trust, on an ephemeral runner without deployment credentials.
Do not turn on direct execution for unreviewed pull requests.

A comparison requires matching SHA-256 digests for the simulator, runtime
and instrumentation pass. Generate both reports with the same installation.
The reported L1 hit rate must agree with its counts within rounding.

The default `artifact-mode: summary` uploads only numeric event counts and
per-level hits, misses and rates for one day. Set `artifact-mode: none` to
skip uploading. Use `artifact-mode: full` only when artifact readers may
access file paths and memory addresses. The full runner-local JSON remains
available to later steps, including when the threshold check fails. Job logs,
step summaries and optional PR comments are separate from the artifact.

With full checkout history, run `python3 action/changed-sources.py "$BASE_SHA" 'examples/**/*.c'`
to get a JSON array for a job matrix. Skip an empty array. Only modified
paths with a baseline are included. Select standalone examples with no
relative includes or external inputs. To include new files, add `--matrix` before the SHA. Each row now has `path` and
`hasBaseline`. Use the rows as `matrix.include`. Set `source` to `${{ matrix.path }}`,
`base-sha` to `${{ matrix.hasBaseline && env.BASE_SHA || '' }}` and
`fail-on-regression` to `${{ matrix.hasBaseline }}`. New files run against the
absolute threshold only. Restrict both revisions to reviewed, trusted code.

Pass one path to `source`, the full commit to `base-sha` and the same preset
to both runs through `config`. The action compiles the base file from a
temporary directory. For multi-file builds supply a complete `baseline-file`
instead. Set `fail-on-regression` to enforce the one-percentage-point
tolerance after the summary, artifact and optional comment are produced.
The `l2-hit-rate` and `l3-hit-rate` outputs are `N/A` when no accesses
were measured at that level. A measured zero is `0`.

Use separate jobs and distinct `artifact-name` values for multiple sources.

Regression checks require two complete unsampled reports with the same profile,
cache geometry, source language, optimization and fidelity settings. Generate
baseline JSON with the current CLI and `--sample 1`. Retain the same compiler
toolchain and input dataset for both runs.
