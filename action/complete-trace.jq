# Arithmetic gates require a measured denominator and a complete runtime trace.
.traceCompleteness as $trace | (.levels.l1d // .levels.l1) as $l1 |
(.events | type == "number" and . > 0 and floor == .) and
(has("capture") == false or (.capture.sampleRate == 1 and .capture.truncated == false)) and
($l1.hitRate | type == "number" and . >= 0 and . <= 1) and
($l1.hits | type == "number" and . >= 0 and floor == .) and
($l1.misses | type == "number" and . >= 0 and floor == .) and
($l1.hits + $l1.misses > 0) and
# Simulator JSON rounds to three fractional digits.
(($l1.hitRate - $l1.hits / ($l1.hits + $l1.misses)) | fabs <= 0.000500000001) and
$trace.endMarker == true and $trace.limitReached == false and
($trace.countMismatch != true) and
$trace.eventsEmitted == .events and $trace.eventsObserved == .events
