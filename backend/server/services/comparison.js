// A comparison can be no more complete than the weakest run in the group.
export function comparisonFidelity(groups, failed = false) {
  const inputs = groups.flatMap(group => Object.values(group.configs).map(run => run.provenance?.fidelity));
  const traces = inputs.map(input => input?.trace);
  const trace = failed || !traces.length || traces.some(t => !['full', 'sampled', 'limited'].includes(t)) ? 'incomplete'
    : traces.includes('limited') ? 'limited' : traces.includes('sampled') ? 'sampled' : 'full';
  const unique = key => [...new Set(inputs.map(input => input?.[key]).filter(value => value != null))];
  const limits = unique('eventLimit');
  const policies = unique('prefetch');
  const degrees = unique('prefetchDegree');
  return {
    trace, sampleRate: inputs[0]?.sampleRate, fastMode: inputs[0]?.fastMode, cacheSegments: inputs[0]?.cacheSegments,
    eventLimit: limits.length === 1 ? limits[0] : undefined, ...(limits.length > 1 && { eventLimits: limits }),
    prefetch: policies.length > 1 ? 'mixed' : policies[0],
    prefetchDegree: degrees.length === 1 ? degrees[0] : undefined,
  };
}

// Always use the first planned variant as baseline, even if some profiles failed.
export function experimentReport(plans, variants) {
  const baselineVariant = plans[0].id;
  const baseline = new Map();
  const summary = [];
  for (const { id, spec } of plans) {
    const group = variants[id];
    for (const row of group.summary) {
      const { config, topSource } = row;
      const fidelity = group.configs[config]?.provenance?.fidelity;
      const cycles = Number.isFinite(row.estimatedCycles) && row.estimatedCycles > 0 ? row.estimatedCycles : null;
      const eligible = fidelity?.trace === 'full' && !fidelity.cacheSegments && row.events > 0;
      if (id === baselineVariant && eligible) baseline.set(config, cycles);
      const base = baseline.get(config);
      const delta = eligible && cycles && base ? cycles - base : null;
      summary.push({
        ...row, variant: id, variantSpec: spec, estimatedCycles: cycles,
        cycleDelta: delta, cycleDeltaPercent: delta == null ? null : delta / base,
        topSource: topSource?.file && topSource.line
          ? { file: topSource.file, line: topSource.line, subsystem: topSource.subsystem } : undefined,
      });
    }
  }
  return { source: 'variant-sources', baselineVariant, summary, variants };
}
