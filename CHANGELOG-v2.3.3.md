# Crustfuscate v2.3.3

## Multiple-return and vararg expansion phase

- Added a packed multi-value channel to each VM frame. The channel stores explicit tuple lengths so nil-containing result lists retain their arity.
- Added dynamic argument expansion for a trailing call or vararg expression, including nested forms such as `outer(inner())`.
- Added dynamic return expansion for trailing calls and varargs, including fixed return values preceding the expanded tail.
- Added fixed-count result adjustment for local declarations, including trailing call and vararg expressions.
- Added VM move propagation for packed tuples and extended register-window pinning for dynamic call/return operands.
- Kept ordinary call expressions single-valued unless they occur in a multi-value position.
- Added regression coverage for dynamic call/return/vararg instruction emission and tuple-handler structure.

## Verification

- Node.js regression suite: 24/24 passing.
- JavaScript syntax checks are run across every project `.js` file.
- No Lua 5.1, Lua 5.4, or Luau executable is installed in this environment. Runtime behavior is therefore not certified by interpreter execution.

## Remaining limitations

- Multi-value expansion for assignments and generic-for expression lists is not yet implemented.
- `select`-style vararg semantics are only available through ordinary global calls; the full Lua expression-list adjustment rules are not yet complete.
- Closure/upvalue lifetime, metamethod, iterator, and cross-runtime compatibility still require executable differential tests.
- Target labels remain metadata, not independent target-specific backends.
