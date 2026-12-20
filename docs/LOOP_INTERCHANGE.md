# Try one candidate without changing the original

```bash
backend/scripts/cache-explore optimize examples/matrix_col.c
backend/scripts/cache-explore optimize examples/matrix_col.c --verify-trusted
```

The first command asks Clang for the C syntax tree and emits a reviewable
diff. The matcher recognizes two rectangular loops initializing an ordinary
two-dimensional int array from their indices. Both trip counts must exceed
one and fit their respective array dimensions. The second subscript varies
fastest after interchange. It leaves the reduction loop alone. Complex
subscripts, variable bounds, volatile storage and function calls are excluded.

The second command **executes both versions directly on the host**. Use only
trusted standalone programs with no external inputs, local headers or side
effects. Both must return success and print the same nonempty output. The
command reports L1 misses and estimated cycles only for complete traces.
A matching checksum is evidence for one test input, never a proof of
equivalence. Review the diff, run your full correctness suite, and measure
the release build on the target machine before adopting the change.

The launcher selects one upstream Clang for syntax analysis, reference builds
and instrumentation. Verification forces unsampled capture and checks compiler
identity and both trace counts. Each instrumented run also has to return
zero and match its native stdout byte for byte. To check a standalone program,
use `cache-explore input.c --check-stdout expected.txt --json` and always check
the CLI exit code before consuming the JSON. Changes are candidate minus original.
