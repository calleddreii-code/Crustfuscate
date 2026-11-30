# Crustfuscate v2.3.2

## Correctness fixes

- Function-call arguments are evaluated in source order and copied into a contiguous VM register window before `CALL`.
- Explicit return-expression values are copied into a contiguous register window before `RETURN`.
- VM calls use a packed result tuple, preserving the number and positions of nil-containing return values when the caller requests a fixed result count.
- Vararg storage now uses explicit indices and a separate count, preserving false and nil slots.
- Numeric `for` loops now select `<=` for positive steps and `>=` for zero/negative steps.
- Register permutation pins implicit `CALL`, `RETURN`, and `VARARG` windows so arithmetic register addressing remains valid. Captured upvalue indices are remapped once per parent function.
- Control-flow flattening now detects control statements nested inside `do` blocks and avoids moving their `break`/`return` behavior into a generated dispatcher loop.
- String constants are UTF-8 hex-encoded in the serialized stream, preventing control bytes from colliding with serialization delimiters.
- Loader structure validation is now meaningful and is no longer wrapped in a `pcall` that silently discards validation failures.
- Unknown target labels are rejected; the selected target is included in the generated output watermark.

## Verification

- Node.js regression suite: 20/20 passing.
- JavaScript syntax checks: all project `.js` files pass `node --check`.
- Deterministic output with a fixed seed remains covered by tests.

## Known limitations

- No Lua 5.1, Lua 5.4, or Luau runtime was available in the build environment. Generated output has **not** been executed in those interpreters as part of this release. The Node tests validate compiler structures and emitted runtime fragments, not full cross-runtime semantic equivalence.
- Target selection is currently validated and recorded in the output header; it does not yet select separate target-specific code generators or prove compatibility with each runtime.
- Full Lua/Luau multiple-return expansion (for example `return f()` and `f(g())`), multi-value vararg expansion, and all closure/upvalue lifetime edge cases still require implementation and differential runtime tests.
- Metamethod behavior, iterator edge cases, and the complete Luau grammar/type system are not certified.
- The current XOR/substitution/rotation pipeline is obfuscating encoding, not cryptographic protection. Runtime decoding material is necessarily present in the output.
