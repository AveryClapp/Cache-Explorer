"""One projection of simulator output for both CLI reports and JSON exports."""
import json
import sys


def read(path):
    with open(path, encoding="utf-8") as stream:
        return json.load(stream)


def summarize(config, data):
    profile = data.get("profile") or {}
    estimate = data.get("summary") or {}
    cycles = estimate.get("estimatedCycles")
    levels = data.get("levels") or {}
    source = estimate.get("topSource")

    def hit_rate(level):
        stats = levels.get(level) or (levels.get("l1") if level == "l1d" else None)
        value = (stats or {}).get("hitRate")
        return value if isinstance(value, (int, float)) else None

    return {
        "config": config,
        "profile": {
            "id": profile.get("id", config),
            "displayName": profile.get("displayName", config),
            **{key: profile.get(key) for key in ("vendor", "architecture", "class", "modelConfidence")},
        },
        "primaryBottleneck": estimate.get("primaryBottleneck", "unknown"),
        "estimatedCycles": cycles if isinstance(cycles, (int, float)) and cycles > 0 else None,
        "confidence": estimate.get("confidence", "unknown"),
        "bottleneckShare": estimate.get("bottleneckShare"),
        "topSource": source if isinstance(source, dict) else None,
        "hitRates": {level: hit_rate(level) for level in ("l1d", "l2", "l3")},
        "events": data.get("events", 0),
    }


def compare(source, args):
    configs = {}
    for name, path in zip(args, args):
        try:
            configs[name] = read(path)
        except (ValueError, OSError) as exc:
            configs[name] = {"error": f"failed to parse simulator output: {exc}"}
    rows = [summarize(name, data) for name, data in configs.items()]
    return {"source": source, "summary": rows, "configs": configs}


def comparable_cycles(run, row):
    trace = run.get("traceCompleteness") or {}
    fidelity = (run.get("provenance") or {}).get("fidelity") or {}
    cycles = row.get("estimatedCycles")
    if (trace.get("endMarker") is True and not trace.get("countMismatch")
            and not trace.get("limitReached") and (run.get("events") or 0) > 0
            and fidelity.get("trace") == "full" and not fidelity.get("cacheSegments")
            and isinstance(cycles, int) and cycles > 0):
        return cycles
    return None


def experiment(source, args):
    variants, rows, baseline = {}, [], {}
    for index, (name, spec, path) in enumerate(zip(args, args, args)):
        group = variants[name] = read(path)
        for row in group["summary"]:
            config = row["config"]
            cycles = comparable_cycles(group["configs"][config], row)
            if index == 0:
                baseline[config] = cycles
            base = baseline.get(config)
            delta = cycles - base if cycles and base else None
            top = row.get("topSource") or {}
            location = None
            if top.get("file") and top.get("line"):
                location = {key: top.get(key) for key in ("file", "line", "subsystem")}
            rows.append({**row, "variant": name, "variantSpec": spec, "topSource": location,
                         "cycleDelta": delta, "cycleDeltaPercent": delta / base if delta is not None else None})
    return {"source": source, "baselineVariant": next(iter(variants)), "summary": rows, "variants": variants}


def shorten(value, width):
    text = str(value or "-")
    return text if len(text) <= width else text[:width - 3] + "..."


def percent(value):
    return "N/A" if value is None else f"{value * 100:.1f}%"


def delta_text(row):
    delta = row["cycleDelta"]
    if delta is None:
        return "N/A"
    return f"{delta:+,} ({row['cycleDeltaPercent'] * 100:+.1f}%)" if delta else "0"


def table(title, columns, rows):
    print(f"\n=== {title} ===\n")
    print(" ".join(f"{label:{align}}" for label, align in columns))
    print(" ".join("-" * int(align[1:]) for _, align in columns))
    for values in rows:
        print(" ".join(f"{str(value if value is not None else 'N/A'):{align}}"
                       for value, (_, align) in zip(values, columns)).rstrip())


def print_report(report):
    variants = "variants" in report
    rows = report["summary"]
    hardware = []
    for row in rows:
        top = row["topSource"] or {}
        location = f"{top['file']}:{top['line']}" if top.get("file") and top.get("line") else "-"
        values = [row["config"], shorten(row["profile"]["displayName"], 22 if variants else 24),
                  row["primaryBottleneck"], row["estimatedCycles"]]
        if variants:
            values.insert(0, shorten(row["variant"], 13))
            values.extend([delta_text(row), percent(row["hitRates"]["l1d"])])
        else:
            values.append(row["confidence"])
        hardware.append([*values, shorten(location, 50 if variants else 52)])

    if variants:
        table("Hardware Experiment Summary", [("Variant", "<13"), ("Config", "<13"), ("Profile", "<22"),
              ("Bottleneck", "<11"), ("Cycles", ">12"), ("Delta", ">17"), ("L1D", ">8"), (" Top Source", "<40")], hardware)
        print("\nDelta is relative to the first variant for the same hardware config.")
        print("Tip: Use --json for full per-variant, per-profile results.")
    else:
        table("Hardware Summary", [("Config", "<13"), ("Profile", "<24"), ("Bottleneck", "<11"),
              ("Cycles", ">12"), ("Conf", "<7"), (" Top Source", "<40")], hardware)
        table("Cache Hit Rates", [("Config", "<13"), ("L1D Hit", ">9"), ("L2 Hit", ">9"), ("L3 Hit", ">9"), ("Events", ">10")],
              ([row["config"], *map(percent, row["hitRates"].values()), row["events"]] for row in rows))
        print("\nTip: Use --json for detailed results")


if __name__ == "__main__":
    mode, source, output, *arguments = sys.argv[1:]
    build = {"experiment": experiment, "compare": compare}[mode]
    report = build(source, iter(arguments))
    if output:
        print(json.dumps(report, separators=(",", ":")))
    else:
        print_report(report)
