# Hardware Explorer interface guidelines

## Product Context

Hardware Explorer helps engineers trace a result back to a line of code, compare runs, and decide how much evidence supports a conclusion.

## Visual Direction

- Use a quiet graphite workspace and keep both themes readable.
- Define shared colors, type sizes, spacing, radii, shadows and motion in `frontend/src/styles/tokens.css`, with the light theme under `[data-theme="light"]` in the same file. Run `npm run tokens:check` from `frontend` to detect raw colors and unused tokens.
- Use `--accent` for focus, selected rows and primary actions.
- Use sage (`--signal-excellent`) for modeled/success, olive (`--signal-good`) for good, amber (`--signal-warning`) for caution, softened red (`--signal-critical`) for critical, blue (`--signal-info`) for neutral information. Tinted chips mix the signal with `transparent` via `color-mix` rather than using new colors.
- Surface tokens `--void`, `--panel`, `--surface`, and `--elevated` should feel layered but not black-on-black.
- Use system sans for controls and monospace for code, values and commands.
- Radii stay compact but less severe: 3px, 6px, 8px.
- Density is a feature. Prefer scannable rows, compact controls, tables, chips, badges, and panel headers over roomy cards.
- Prefer sentence case and reserve bright signal colors for changes that need attention.

## Layout Rules

- Start with an editor and results panel. Keep examples and run settings closed until requested. On phones, show Results when analysis finishes.
- Cards are for repeated items, modal rows, and framed data panels only.
- Do not put cards inside cards.
- Use full-width modal bands or dense split panes for complex flows.
- Preserve stable dimensions for toolbars, buttons, grids, and status bars so progress/status text does not shift layout.

## Interaction Patterns

- Use compact text buttons for clear commands. Use icon-style buttons only where the symbol is familiar and has a tooltip/title.
- For selects, use the existing `StyledSelect` pattern for toolbar choices.
- For toggles, use existing active-state buttons or checkboxes.
- Status bar progress should be bounded and never resize the footer.
- For modals, use shared `.batch-modal-*` shell classes.

## Product Priorities

- Make result fidelity and provenance visible.
- Make verified workload status, history, and regressions easy to scan.
- Explain unavailable or degraded hardware/model fields in-place.
- Keep reproducible commands and exports close to results.
- Label controls with the action they perform.
