# Runnable (in Blood)

A small, fast, predictable, sandboxed scripting language implemented in Blood — designed for embedding in hosts such as Turin harnesses, Runway routes, and CMS rules.

This is **Runnable 02** (Language Foundations). See [`DECISIONS.md`](DECISIONS.md), [`MEASUREMENTS.md`](MEASUREMENTS.md), and [`GAPS.md`](GAPS.md).

## Language overview (Runnable 02)

- **Values:** `number` (IEEE-754 f64), `bool`, `string` (double-quoted only, with `${expr}` interpolation and `\${` escape), `null`, arrays `[...]`, objects `{ a, b: 1, ...other }`, and functions/closures.
- **Bindings & scope:** `let` only, block-scoped, declaration before use everywhere (for both variables and functions). No forward references and no mutual recursion. Named `fn` declarations support direct self-recursion.
- **Strict operators:** `==` / `!=` are strict structural/value equality (never coerce across types); `+` accepts only `number + number` or `string + string`; `<` / `<=` / `>` / `>=` require matching types. Optional chaining `?.` / `?[` and nullish coalescing `??` treat only `null` as absent.
- **Functions & closures:** `fn name(a, b = 1) { ... }`, `fn name(x) => expr`, and anonymous `fn (x) => expr`. Closures capture outer bindings **by value (read-only)** at closure creation time — mutating a captured binding is a compile error (use a shared object for intentional shared mutable state).
- **Implicit `this` callbacks & `->` pipelines:**
  ```runnable
  orders
    .filter(this.paid)
    .map(this.total)
    .sum()
    -> apply_discount(10)
  ```
- **Control flow & `match`:** `if / else`, `while`, `for (x in items)`, `for (k, v in obj)`, `break`, `continue`, and expression-form `match (v) { "gold" => 20, _ => 0 }`.
- **Expected failures & `else` recovery:**
  - Raise expected failures with `fail "reason"` (statement or expression position, e.g. `x ?? fail "missing"`).
  - Recover with lowest-precedence `else`:
    - `expr else fallback`
    - `expr else { return ...; }` (recovery block must exit via `return` or `fail`)
    - `expr else (err) { return ...; }`
  - Success path has zero per-call error checks; runtime errors, permission denials, and sandbox limits are **terminal** and never caught by `else`.

## Language reference

### Loops

- `for (x in arr) { ... }` iterates over the elements of an array.
- `for (k, v in obj) { ... }` iterates over an object's keys and values in insertion order.
- `for (i, x in arr) { ... }` iterates over an array's zero-based numeric indices and elements.

```runnable
let out = [];
for (k, v in { host: "local", port: 80 }) { out.push("${k}=${v}"); }
for (i, x in ["a", "b"]) { out.push("${i}:${x}"); }
```

All three forms support `break` and `continue`. Each iteration creates fresh loop bindings, and a closure captures the values of the iteration in which it was created. The loop reads the collection directly and checks its current length before each iteration.

### Type inspection

`type(value)` is a built-in function that returns one of these strings:

| Value | Result |
|---|---|
| `null` | `"null"` |
| `true`, `false` | `"bool"` |
| Number | `"number"` |
| String | `"string"` |
| Array | `"array"` |
| Object, including the `Object`, `JSON`, and `Math` globals | `"object"` |
| Closure, host function, or `type` itself | `"function"` |

### Sorting

- `arr.sort()` returns a new array sorted in ascending order.
- `arr.sortBy(fn)` calls the function once per element to obtain a sort key and returns a new array sorted by those keys, for example `items.sortBy(this.price)`. For descending numeric order, negate the key: `items.sortBy(-this.price)`.

Both methods leave the original array unchanged and are stable: elements with equal values or keys keep their relative order. The values passed to `sort()`, or the keys returned for `sortBy()`, must be all numbers or all strings. Empty arrays return a new empty array. Mixed types, elements or keys that are neither numbers nor strings, and `NaN` raise a terminal runtime error.

### Unicode

Strings are stored as UTF-8. String `length`, indexing, and `slice()` count Unicode code points rather than bytes or grapheme clusters. Splitting with an empty separator also splits by code point.

`toLowerCase()` and `toUpperCase()` perform Unicode case conversion:

```runnable
"café über".toUpperCase(); // "CAFÉ ÜBER"
"CAFÉ ÜBER".toLowerCase(); // "café über"
```

### Built-ins and host capabilities

- **Arrays:** `length`, `push`, `sum`, `join`, `includes`, `slice`, `filter`, `map`, `flatMap`, `find`, `some`, `every`, `reduce`, `sort`, `sortBy`.
- **Strings:** `length`, `trim`, `toLowerCase`, `toUpperCase`, `replace`, `split`, `slice`, `includes`, `startsWith`, `endsWith`.
- **Globals:** `type`, `JSON.parse`, `JSON.stringify`, `Object.keys`, and `Math.floor`, `Math.ceil`, `Math.round`, `Math.abs`, `Math.min`, `Math.max`.
- **Host bindings & static imports:**
  - Hosts declare automatic host binding names at compile time via `compile_with(source, env_names)` and supply per-invocation values via `Bindings.inject(name, value)` + `Vm.run_with(prog, bindings)` (or `Vm.eval_with(source, bindings)`).
  - Scripts declare explicit capability/module dependencies at the top level (before any other statement or declaration) using static imports with mandatory semicolons:
    ```runnable
    import mail, integrations/slack, billing/stripe/charge as charge;
    ```
    The local name defaults to the last path segment (`mail`, `slack`), or the alias after contextual `as` (`charge`). Hosts satisfy requested dependencies per invocation via `Bindings.provide(dep, value)`.
  - Both automatic host bindings and explicit imports are **read-only** (enforced at compile time; object property mutation and inner block shadowing remain allowed), **sparse** (only referenced automatic host bindings are required at runtime, inspectable via `prog.bindings` and `prog.imports`), and captured by **snapshot** in closures.
  - Duplicate names declared to `compile_with` are compile errors. At run time, if the host calls `Bindings.inject` more than once for the same name, or `Bindings.provide` more than once for the same dependency, the **last** value wins. `eval_with` follows the same run-time rule.
  - Host namespaces are ordinary Runnable objects holding native function values (`vm.namespace("mail", ["send"])`, `vm.host_fn("mail", "send")`), so `mail.send(m)` and `let send = mail.send; send(m)` both work naturally.

## Architecture

- **Single-pass lexer & Pratt compiler** (`runnable/lexer.blood`, `runnable/compiler.blood`, `runnable/bytecode.blood`): resolves locals, captures, and direct self-recursion in one pass with no AST. Built-in method names are resolved to numeric IDs at compile time.
- **Compact stack VM & mark-sweep GC** (`runnable/vm.blood`, `runnable/value.blood`, `runnable/host.blood`): value-capture closures, step/memory/deadline/call-depth limits, host `retain`/`release` handles, and in-VM `CallbackIter` state-machine execution for array callback methods.

### Safe embedding contract

- **Temporary values (`Scope`):** Any heap-allocated `Value` (`Str`, `Array`, `Object`, `Closure`) created by the host or returned from `eval` / `eval_with` / `run` / `run_with` / `call` is only rooted for the duration of an active `Scope`. Open one with `let s = vm.enter_scope(); defer vm.exit_scope(move s)` before building inputs or inspecting outputs. `Scope` is a `linear struct`, so Blood enforces cleanup on every exit path (normal return, `?`, compile error, app failure, or terminal limit). Ordinary script allocations inside `exec_loop` are never added to `Scope`.
- **Internal protection:** `Vm.namespace`, `Vm.run_with`, `Vm.eval_with`, and `Host.call` open internal scopes automatically so intermediate values and resolved entry arguments cannot be collected mid-construction or during program loading.
- **Persistent values (`Handle`):** To keep a value alive past `exit_scope` (across requests or explicit `vm.gc()`), call `let h = vm.retain(val)?`, read it back inside a scope with `vm.get(h)?`, and release it with `vm.release(h)?`.
- **Stale and cross-VM rejection:** Every heap `Value` carries a 32-bit slot generation (packed into `Value`'s 16-byte layout) seeded per VM. Collected, slot-reused, released, and cross-VM references are rejected with `EsError.Runtime` across all host APIs (`obj_get`, `obj_set`, `arr_push`, `as_str`, `to_json`, `retain`, `call`, `run_with`, `eval_with`, `Host.call`), and `to_str` returns `"<stale>"`. Never silently aliases another heap object.
- **Non-reentrant:** Calling `eval`/`run`/`call` on a `Vm` from inside its own `Host.call` is rejected.

```blood
let s = vm.enter_scope()
defer vm.exit_scope(move s)

let req = vm.obj_new()?
vm.obj_set(req, "user", vm.str_val("jay")?)?
let b = runnable.Bindings.new()
b.inject("req", req)
b.provide("mail", vm.namespace("mail", ["send"])?)

let out = vm.run_with(prog, b)?   // rooted in `s` until exit_scope
let json = vm.to_json(out)?       // safe even if GC ran
let keep = vm.retain(out)?        // survives past exit_scope & vm.gc()
```

### Memory cap

`Limits.max_memory_bytes` (default 1 MiB) covers **VM-accounted memory only**. It is not a limit on total allocator usage or process memory. The following allocations fall outside the cap:

- Host source text.
- Transient lexer/compiler buffers.
- Host-owned `Bindings` passed per invocation.
- Execution stacks: `stack`, `frames`, `recover_handlers`, and `iters`.
- Vec spare capacity.

### Binary size

The stripped size-optimized plain host with Runnable (`min_host_with_final`) is **284,848 B** (**225,280 B / 220 KiB** incremental over `min_host_without` 59,568 B; **+4,096 B / +4 KiB** vs `host-bindings`). A host exercising `compile_with`, `Bindings`, `Vm.namespace`, `Vm.host_fn`, and `Vm.run_with` (`min_host_with_bindings`) is **297,136 B** (**237,568 B / 232 KiB** incremental over `min_host_without`; **+4,096 B / +4 KiB** vs `host-bindings`). Historical/alternative `host-plain` measurements are retained in [`MEASUREMENTS.md`](MEASUREMENTS.md).

## Building & running

Requires **Blood `0.0.28`**. Run each command from the repository root.

```bash
# Unit tests (18 suites)
(cd runnable && blood test)

# Conformance suite (34 .rn cases)
(cd conformance_runner && blood build --release)
./conformance_runner/runnable_conformance conformance

# CLI: run a script file or pipe a script on stdin
(cd cli && blood build --release --opt z --lto full --strip-blame)
./cli/runnable_cli conformance/01_values_and_literals.rn

# Benchmarks (kept outside shipped binary)
(cd benches && blood build --release && ./runnable_benches order 1000 && ./runnable_benches objects 1000)

# Fuzzer
(cd fuzz && blood build --release)
./fuzz/runnable_fuzz 20000 1 fuzz/corpus.txt
./fuzz/runnable_fuzz 20000 1 fuzz/corpus.txt --gc-stress
./fuzz/runnable_fuzz replay 1 fuzz/corpus.txt
```
