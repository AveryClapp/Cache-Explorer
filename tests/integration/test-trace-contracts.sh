#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
sim=backend/cache-simulator/build/cache-sim

# Exercise the actual composite step with a diagnostic-only local stand-in.
action_step() {
  CACHE_EXPLORER_EXCLUDE=foo HARDWARE_EXPLORER_DESCRIBE_FUNCTIONS=1 CACHE_EXPLORE=fixture INPUT_CONFIG=educational bash -e -c "
    fixture() { [[ -z \$CACHE_EXPLORER_EXCLUDE\$HARDWARE_EXPLORER_DESCRIBE_FUNCTIONS ]] || return 1; echo private-diagnostic >&2; return $1; }
    $(sed -n '/^        analyze() {$/,/^        }$/p' action/action.yml)
    analyze input.c /dev/null"
}
[[ -z "$(action_step 0 2>&1)" ]]
log=$(action_step 1 2>&1) && exit 1
[[ "$log" == *'Analysis failed'* && "$log" != *private-diagnostic* ]]
legacy='L 0x1000 4 main.c:1 T1\n'
capture=(backend/scripts/cache-explore run --json)
if "${capture[@]}" /usr/bin/printf "$legacy" 2>&1; then
  echo 'Program output must not silently become an empty measurement' >&2
  exit 1
fi
"${capture[@]}" --legacy-stdout /usr/bin/printf "$legacy" | jq -e '.events == 1'
for limit in 0 2000001 99999999999999999999 invalid; do
  diagnostic=$(bash backend/scripts/cache-explore-pin --max "$limit" /usr/bin/true 2>&1) && exit 1
  [[ "$diagnostic" == *'--max must be an integer'* ]]
done

# Exercise the legacy wrapper without a Pin SDK or a platform-specific binary.
python3 - <<'PYTEST'
from pathlib import Path
import json, os, shutil, subprocess, tempfile

with tempfile.TemporaryDirectory() as tmp:
    backend = Path(tmp) / 'backend'
    wrapper = backend / 'scripts/cache-explore-pin'
    tool = backend / 'pin-tool/obj-intel64/cache_profiler.so'
    sim = backend / 'cache-simulator/build/cache-sim'
    for file in [wrapper, tool, sim]:
        file.parent.mkdir(parents=True)
    shutil.copy('backend/scripts/cache-explore-pin', wrapper)
    tool.touch()
    sim.symlink_to(Path('backend/cache-simulator/build/cache-sim').resolve())
    pin = Path(tmp) / 'pin'
    pin.write_text(r'''#!/bin/bash
[[ $3 == -o && $5 == -max && $6 == 2000000 ]] || exit 1
printf 'L 0x1000 4 main.c:1 T1\n' > "$4"
''')
    pin.chmod(0o755)
    trace = Path(tmp) / 'trace'
    result = subprocess.check_output(['bash', wrapper, '--output', trace, '--json', '/usr/bin/true'],
                                     env={**os.environ, 'PIN_ROOT': tmp})
    assert json.loads(result)['events'] == 1 and trace.stat().st_size > 0
PYTEST

score() {
  printf '%b' "$1" | "$sim" --json --expect-trace-end | jq -e -f action/complete-trace.jq >/dev/null
}
score "${legacy}# hardware-explorer-end 1 1\n"
for trailer in '' '# hardware-explorer-end 1 10' '# hardware-explorer-end 2 2'; do
  if score "$legacy$trailer\n"; then
    echo "Accepted incomplete measurement: $trailer" >&2
    exit 1
  fi
done
reference='{"profile":{"id":"amd"},"cacheConfig":{"l1d":{"sizeKB":32}},"provenance":{"source":{"language":"c","optLevel":"-O0"},"fidelity":{"sampleRate":1,"trace":"full","cacheSegments":false}}}'
reference=$(jq '.provenance.toolchain |= (.simulator.sha256="a"*64 | .runtime.sha256="b"*64 | .instrumentationPass.sha256="c"*64)' <<< "$reference")
rate() {
  jq -n --argjson rate "$1" '{events:10000,levels:{l1d:{hits:9496,misses:504,hitRate:$rate}},
    traceCompleteness:{endMarker:true,limitReached:false,eventsObserved:10000,eventsEmitted:10000}}' |
    jq -e -f action/complete-trace.jq >/dev/null
}
rate 0.950
for metadata in '{"sampleRate":2,"truncated":false}' '{"sampleRate":1,"truncated":true}' null; do
  if printf '%b' "${legacy}# hardware-explorer-end 1 1\n" | "$sim" --json --expect-trace-end |
      jq --argjson capture "$metadata" '.capture=$capture' | jq -e -f action/complete-trace.jq >/dev/null; then
    echo "Accepted conflicting capture metadata" >&2
    exit 1
  fi
done
if rate 0.980; then echo 'Accepted contradictory hit rate' >&2; exit 1; fi
compare() {
  printf '%s\n%s\n' "$reference" "$1" | jq -es --argjson expected 2 -f action/comparable.jq >/dev/null
}
compare "$reference"
for change in '.profile.id="apple"' '.provenance.fidelity.sampleRate=3' '.cacheConfig.l1d.sizeKB=16' '.provenance.fidelity.trace="limited"' \
    '.multicore=true' '.cores=4' '.subsystems.topology.activeCores=2' \
    '.provenance.source.defines=["-DB=1"]' '.provenance.source.includes=["-Iother"]' \
    '.provenance.toolchain.simulator.sha256=("f"*64)' '.provenance.toolchain.runtime.sha256=("f"*64)' \
    '.provenance.toolchain.instrumentationPass.sha256=("f"*64)' 'del(.provenance.toolchain.runtime)' \
    '.provenance.toolchain.compiler.version="different"'; do
  if compare "$(jq "$change" <<< "$reference")"; then
    echo "Accepted inconsistent measurement: $change" >&2
    exit 1
  fi
done
printf '%s' '{"events":4,"source":"private","levels":{"l1d":{"hits":3,"misses":1,"hitRate":0.75,"address":"private"},"l2":{"hits":{"private":1}}}}' |
  jq -e -f action/summary.jq |
  jq -e '.events == 4 and .levels.l1d.hits == 3 and .levels.l2.hits == null and (tostring | contains("private") | not)' >/dev/null
for level in l1 l1d; do
  printf '{"events":10000,"levels":{"%s":{"hits":9496,"misses":504,"hitRate":0.950},"l2":{"hits":0,"misses":0}}}' "$level" |
    jq -e -f action/summary.jq |
    jq -e '.levels.l1d.hitRate == 0.9496 and .levels.l1d.hitRate < 0.95 and .levels.l2.hitRate == null' >/dev/null
done
# Two analyses in a single job must not overwrite the first baseline.
python3 - "$reference" <<'PYTEST'
import json, os, subprocess, sys, tempfile
from pathlib import Path

step = Path('action/action.yml').read_text().split('        umask 077', 1)[1].split('    - name:', 1)[0]
script = 'fixture() { cat "$1"; }\numask 077' + step
with tempfile.TemporaryDirectory(prefix="runner temp ") as tmp:
    source = Path(tmp) / 'result.json'
    output = Path(tmp) / 'outputs'
    result = dict(json.loads(sys.argv[1]), events=100, traceCompleteness=dict(
        endMarker=True, limitReached=False, eventsObserved=100, eventsEmitted=100))
    baseline = ''
    for hits, gate in [(98, 'pass'), (75, 'fail')]:
        result['levels'] = dict(l1d=dict(hits=hits, misses=100-hits, hitRate=hits/100),
                                l2=dict(hits=0, misses=4), l3=dict(hits=0, misses=0))
        source.write_text(json.dumps(result))
        output.write_text('')
        env = dict(os.environ, GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=os.devnull, RUNNER_TEMP=tmp,
                   GITHUB_ACTION_PATH=str(Path("action").resolve()), INPUT_SOURCE=str(source), BASE_SHA="",
                   ARTIFACT_MODE="summary", INPUT_FAIL_ON_REGRESSION=str(bool(baseline)).lower(),
                   INPUT_BASELINE_FILE=baseline, INPUT_THRESHOLD="", CACHE_EXPLORE="fixture")
        subprocess.run(['bash', '-eo', 'pipefail', '-c', script], env=env, check=True, capture_output=True)
        fields = dict(line.split("=", 1) for line in output.read_text().splitlines())
        assert fields['gate'] == gate
        assert fields['l2_hit_rate'] == '0' and fields['l3_hit_rate'] == 'N/A'
        assert fields['result_json'] != baseline
        baseline = baseline or fields['result_json']
        assert json.loads(Path(baseline).read_text())["levels"]["l1d"]["hits"] == 98
PYTEST
echo 'Trace contracts passed.'
