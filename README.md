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

- **Mandatory scopes (`Scope`):** An active `Scope` (`let s = vm.enter_scope(); defer vm.exit_scope(move s)`) is **required** for host-created heap values (`str_val`, `obj_new`, `arr_new`, `namespace` — rejected before allocation if missing) and for heap-backed results from `eval`, `eval_with`, `run`, `run_with`, `call`, `obj_get`, and `get`. Plain scalar values (`HostValue.null()`, `HostValue.bool(b)`, `HostValue.num(n)`) and `Vm.host_fn` require no scope. Every public execution entry point (`eval`, `eval_with`, `run`, `run_with`, `call`) also requires an active scope, checked before compiling or executing anything, so a missing scope can never let a script run and cause host side effects before failing. `Scope` is a `linear struct`, enforcing cleanup on every exit path; closing a scope on the wrong VM or out of LIFO order does not trap: it **poisons** the VM (see below). Ordinary script allocations in `exec_loop` never touch `Scope`.
- **Scope misuse poisons the VM:** `exit_scope` stays infallible so it can be used in `defer`. If it is called on a VM other than the one that opened the scope, or on a scope that is not the innermost open scope, the VM is marked poisoned: every scope still open on that VM is closed and its root accounting refunded, so no roots are stranded and the scope stack is left empty and consistent. Every later public VM call that can fail (including `fail_app`) then fails with `RuntimeError ... VM poisoned by scope misuse ...; discard this VM`. Tokens of scopes that were cleared become harmless no-ops when their `defer` runs. If a scope was closed on the wrong VM, the VM that opened it is not poisoned: it simply keeps that scope open, so its roots stay protected; discard it too, because that scope can no longer be closed. Never continue using a poisoned VM.
- **Independent extraction lifetimes:** Heap values extracted via `Vm.obj_get` or `Vm.get` are independently rooted in the active `Scope`, so they remain valid until `exit_scope` even if the parent property is overwritten or the `Handle` is released.
- **Internal protection:** `Vm.namespace`, `Vm.run_with`, `Vm.eval_with`, and `Host.call` maintain automatic internal scopes for intermediate values and binding preparation.
- **Persistent values (`Handle`):** To keep a value alive past `exit_scope` or explicit `vm.gc()`, call `let h = vm.retain(val)?`, read it back inside a scope with `vm.get(h)?`, and release it with `vm.release(h)?`.
- **Deterministic cross-VM & stale-reference rejection:** The host API uses `HostValue` (24 B, carrying deterministic 64-bit VM ownership + the 16-byte internal `Value`, unforgeable by hosts). Internal script execution uses the 16-byte `Value` with zero ownership checks in `exec_loop`. Collected, retired, slot-reused, released, and cross-VM references are deterministically rejected across all host APIs, and `to_str` returns `"<stale>"`. Slots reaching `MAX_LIVE_GEN` (`0xFFFFFFFD`) are permanently retired rather than wrapping or trapping.
- **Collection & bindings guidance:** Use `vm.gc_if_grown(65536)` between invocations on warm VMs to collect conditionally. It compares current VM-accounted memory with the accounted memory recorded at the end of the previous collection, so it measures **accounted-memory growth since the previous collection**, not known garbage: growth includes newly allocated live data as well as garbage. Because the baseline is what survived the last collection, a VM whose live working set exceeds 64 KiB does not collect on every call. Inspect `Program.bindings` / `Program.imports` and supply only referenced bindings per invocation.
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
// After exit_scope: vm.gc_if_grown(65536)
```

### Short-lived and nested scopes

Each heap value rooted in a scope costs 16 B of root storage until that scope closes, and rooting the same value twice stores it twice (there is no deduplication). A long-lived scope that processes many results therefore accumulates roots. Use a short-lived nested scope for each item: closing it releases that item's roots, while values stored in objects rooted by the outer scope (or retained) stay alive.

```blood
let batch = vm.enter_scope()
defer vm.exit_scope(move batch)
let summary = vm.obj_new()?          // kept for the whole batch, rooted in `batch`
for i in 0..10000 {
    let item = vm.enter_scope()      // nested, short-lived
    defer vm.exit_scope(move item)
    let row = vm.run(prog)?          // heap result plus any temporaries rooted only in `item`
    vm.obj_set(summary, key(i), row)? // stored in `summary`, which keeps it alive
    write(vm.to_json(row)?)
}                                    // `item` roots released after every row
let keep = vm.retain(summary)?       // survives `batch` and later collections
```

Close nested scopes in LIFO order (the reverse order `defer` gives automatically); closing an outer scope first poisons the VM.

### Memory cap

`Limits.max_memory_bytes` (default 1 MiB) covers **VM-accounted memory only**. It is not a limit on total allocator usage or process memory. Observed process-RSS multipliers (e.g., 1.28×–7.38× post-GC accounted bytes across measured workloads in `docs/verification-feasibility.md`) are workload-specific measurements, not guaranteed upper bounds. The following allocations fall outside the cap:

- Host source text.
- Transient lexer/compiler buffers.
- Host-owned `Bindings` passed per invocation.
- Execution stacks: `stack`, `frames`, `recover_handlers`, and `iters`.
- Vec spare capacity.

### Native resources

Hosts can expose live, host-owned resources (images, HTTP request/response objects, live header views, etc.) without copying them into VM objects or teaching the VM about host types:

- **Mint & inspect:** `vm.native_val(kind: u16, id: u64)` allocates a generation-tracked native slot (requires an active `Scope`). `vm.native_info(v)` returns `Option<NativeRef>` (`NativeRef { kind: u16, id: u64 }`) after validating VM ownership and liveness.
- **Revoke deterministically:** `vm.native_revoke(v)` is idempotent, returns `true` if a live slot was revoked (and `false` if already revoked/collected/reused), bumps or retires the slot generation, and wins over retained `Handle`s, closures, aliases, and nested views.
- **Host callbacks:** `service Host` adds three default-failing methods (`native_get`, `native_set`, `native_call`) so existing hosts that don't use native resources need no changes. `NativeCall` carries `{ recv, resource, name, args }` so chainable methods can return `call.recv` with zero VM allocations.
- **Examples:**
  - `examples/native_minimal/` — minimal single-match host with `images.open("cover")`, `image.quality = 85`, `image.resize(1200, 800)` returning `call.recv`, and `defer` revocation.
  - `examples/native_resources/` — multi-module host routing by kind constants (`images.blood`, `http.blood`, `guard.blood`), live nested `response.headers` view, host-owned `ResourceGuard` tracking resources created before and inside host calls with rollback on failed registration.
- **Retained handles:** `vm.get(h)` fails once the resource behind `h` has been revoked, while `vm.release(h)` still succeeds. Retaining a resource keeps its slot reachable; it never extends the resource's validity or authority, and a stale handle can never reach a replacement that reuses the slot.
- **Nested views are separate capabilities:** a child view such as `response.headers` is its own registered native slot. Revoking the parent does **not** invalidate separately registered child slots, so a script that kept `response.headers` can still use it after the host revokes `response`. The host must revoke each child itself (or invalidate it on the host side, e.g. by checking the parent's state in the child's operations). `examples/native_resources` registers the headers view in the same `ResourceGuard` as `request` and `response`, so invocation cleanup revokes all of them. Caching the child through a retained `Handle` is fine, because `get` fails once that child is revoked.
- **Native values passed to the host:** the VM rejects a revoked native value before dispatch when it is a direct argument to a host function or native method, or the value assigned by a native property/index write. The run ends with the terminal error `stale native resource`, and the host is not called. Hosts therefore receive only live native values in those positions and do not need to re-check them. A native value nested inside an array or object argument is not inspected; a host that pulls natives out of containers should validate them with `vm.native_info(v)`. A revoked native returned by the host is rejected as stale.
- **Method extraction:** there is no bound-method value. Reading a known method name as a property calls `native_get`, and the host decides whether that name is a method; both examples reject `image.resize` with `cannot extract native method 'resize'; wrap it in fn(...) => ...`.
- **Quotas:** host resource quotas (count and bytes in `ResourceGuard`) are application-level and raise recoverable `AppFail`, which a script can handle with `else`. VM sandbox limits (steps, memory, deadline, call depth) are terminal and cannot be caught. Quota byte arithmetic uses saturating addition, so it cannot overflow.


## Transparent suspension (Increment 1)

Host functions (`Host.call`) and native methods (`Host.native_call`) return a 32-byte `@derive(Copy)` `HostStep`:

- `HostStep.Done(val)` — completes synchronously with zero heap allocation or drop glue.
- `HostStep.Suspend(op_id)` — parks the VM's explicit stack, call frames, recovery handlers, and active collection iterators without holding a Blood stack frame or `Scope`.

Resumable execution API on `Vm`:
- `vm.start(prog)` / `vm.start_with(prog, bindings)` -> `RunStatus { Completed(HostValue), Suspended(SuspendToken) }`
- `vm.resume(token, val)` / `vm.resume_fail(token, err_val)` -> `RunStatus`
- `vm.cancel(token)` — releases all execution state and leaves the VM reusable
- `vm.is_suspended()` -> `bool`

Key guarantees:
- **Zero new syntax or bytecode:** scripts write ordinary sequential code, `items.map(http.get)`, nested closures, and `else` recovery blocks.
- **Cumulative active execution time:** `Limits.max_duration_ms` pauses while suspended and charges active VM execution plus synchronous native time. External operation timeouts and wall-clock deadlines belong to the host via `vm.cancel(token)`. If the budget is exhausted *before* a host call, the VM fails with `EsError.Timeout` before calling the host. If synchronous work *inside* a host call exhausts the budget just before returning `HostStep.Suspend(op_id)`, the VM still returns `RunStatus.Suspended(tok)` so the host receives `tok.op_id` to cancel the already-started external operation; `vm.is_timed_out()` reports `true`, and any `resume`/`resume_fail` fails immediately with `EsError.Timeout`.
- **Token integrity:** `SuspendToken` carries `(owner, exec_gen, op_id)`. Duplicate, stale, cross-VM, and reused-`op_id` tokens are rejected without corrupting a live suspension. Both `resume` and `resume_fail` validate the token *and* the supplied value (foreign VM, stale, or revoked native) before consuming the suspension, so rejected arguments leave the legitimate suspension usable.
- **Poisoning & cleanup:** A poisoned VM stays permanently unusable for ordinary execution, but `vm.cancel(token)` remains allowed strictly as a cleanup path: outstanding native continuations receive exactly-once LIFO `CallbackOutcome.Terminal` cleanup with no script re-entry.
- **`set_limits` & memory charging:** `vm.set_limits(limits)` is fallible (`fails { EsError }`) and permitted only on an idle, healthy VM (not poisoned, not suspended, not inside a host call); lowering `max_memory_bytes` below live accounted usage after collection fails and leaves the previous limits intact. `retain`, `obj_set`, and `arr_push` follow the same `make_room`-before-charge allocation policy as other heap APIs while keeping arguments rooted across collection.
- **Unexpected sync suspend:** synchronous `run`/`run_with`/`eval`/`eval_with`/`call` fails with `EsError.UnexpectedSuspend { op_id }`, resetting the VM and giving the host the `op_id` to cancel any external operation it already started.
- **Example:** `examples/async_suspend/` demonstrates sequential async operations, `items.map(http.get)`, `resume_fail` -> `else` recovery, timeout/disconnect/shutdown cancellation, sync unexpected-suspend cleanup, and host-side suspension prohibition.


## Native-to-script callbacks (Increment 2)

`HostStep` adds a third variant `HostStep.Call` (still 32 B `@derive(Copy)`), allowing a host call or native method to invoke a script callback inside `exec_loop` with zero Blood recursion and zero driver loop required for synchronous hosts:

- `vm.call_script(callee, move args, cont_id) -> HostStep` — stages a callback invocation (must be returned as `HostStep.Call`; inconsistent `Done`/`Suspend`/errors clear staged state and fail cleanly).
- `Host.on_callback_done(cont_id, outcome: CallbackOutcome, mut vm) -> HostStep` — receives `Ok(val)`, `AppFail(err)`, `Terminal`, or `Cancelled`.
- **Deterministic LIFO cleanup:** nested native continuations unwind in strict reverse order, each cleanup runs exactly once, failing cleanup cannot block remaining mandatory cleanup, and `Terminal`/`Cancelled` paths stay terminal (rejecting `Suspend`/`Call`).
- **Call-depth accounting & ownership contract:** `vm.call_script` validates `max_call_depth` and callability *before* staging. Before `call_script` succeeds (or if the host does not return `HostStep.Call`), the host owns `cont_id` and cleans up via `errdefer`. Once `call_script` succeeds and `HostStep.Call` is returned, the VM owns `cont_id` and guarantees `Host.on_callback_done(cont_id, ...)` runs exactly once on every exit path, with `outcome` GC-rooted on the VM stack for the duration of the hook.
- **Example:** `examples/cache_callbacks/` demonstrates `cache.remember` with multiple async `http.get` ops, synchronous `run_with` mode with no driver loop, nested `db.transaction` + `cache.remember` rollback on callback failure, and LIFO cleanup on cancellation.
### Binary size

Under Blood `0.0.30` (`--release --opt z --lto full --strip-blame`, stripped), incremental over `min_host_without` (71,936 B):

- Plain host (`host_plain`): **276,736 B** (**204,800 B / 200.0 KiB** incremental; `+4,096 B` stripped / `+5,064 B` `.text` vs `30cf637`).
- Bindings host (`host_bind`): **289,024 B** (**217,088 B / 212.0 KiB** incremental; `+4,096 B` stripped / `+4,480 B` `.text` vs `30cf637`).
- Native resource host (`host_native`): **313,600 B** (**241,664 B / 236.0 KiB** incremental; `+24,576 B` stripped / `+21,272 B` `.text` vs `host_bind`).
- Resumable suspension host (`host_suspend`, Increment 1): **293,120 B** (**221,184 B / 216.0 KiB** incremental; **`+4,096 B`** stripped / `+4,240 B` `.text` vs `host_bind`; **`+0 B`** stripped on sync-only hosts).
- Full suspension + callbacks host (`host_full`, Increment 2): **305,408 B** (**233,472 B / 228.0 KiB** incremental; **`+16,384 B`** stripped vs `main host_bind`, **`+12,288 B`** over Increment 1 `host_suspend`; `.text`: 233,548 B).

Full breakdowns and historical `0.0.28` figures are in [`MEASUREMENTS.md`](MEASUREMENTS.md).

## Building & running

Requires **Blood `0.0.30`**. Run each command from the repository root.

```bash
# Unit tests (24 runnable suites; 30 workspace suites including examples)
blood test
(cd runnable && blood test)

# Native resource examples
(cd examples/native_minimal && blood run)
(cd examples/native_resources && blood run)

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
