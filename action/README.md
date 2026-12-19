# Trusted source comparison

The composite action executes the selected program directly. Use only for
code you trust, on an ephemeral runner without deployment credentials.
Do not turn on direct execution for unreviewed pull requests.

The action uploads the full JSON report for one day, including runs that
fail the regression threshold. Reports can contain file paths and memory
addresses. Use a repository whose artifact readers may access that data.

With full checkout history, run `python3 action/changed-sources.py "$BASE_SHA" 'examples/**/*.c'`
to get a JSON array for a job matrix. Skip an empty array. Only modified
paths with a baseline are included. Select standalone examples with no
relative includes or external inputs. New files need a candidate-only run.

Pass one path to `source`, the full commit to `base-sha` and the same preset
to both runs through `config`. The action compiles the base file from a
temporary directory. For multi-file builds supply a complete `baseline-file`
instead. Set `fail-on-regression` to enforce the one-percentage-point
tolerance after the summary, artifact and optional comment are produced.
Use separate jobs and distinct `artifact-name` values for multiple sources.

Regression checks require two complete unsampled reports with the same profile,
cache geometry, source language, optimization and fidelity settings. Generate
baseline JSON with the current CLI and `--sample 1`. Retain the same compiler
toolchain and input dataset for both runs.
