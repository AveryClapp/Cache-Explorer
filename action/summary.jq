# Keep only numeric aggregates. Never retain arbitrary keys or nested values.
def number_or_null: if type == "number" and isfinite then . else null end;
def level: {hits: (.hits | number_or_null), misses: (.misses | number_or_null)} | .hitRate = (if .hits != null and .misses != null and .hits + .misses > 0
                           then .hits / (.hits + .misses) else null end);
{events: (.events | number_or_null),
 levels: {l1d: ((.levels.l1d // .levels.l1) | level),
          l2: (.levels.l2 | level), l3: (.levels.l3 | level)}}
