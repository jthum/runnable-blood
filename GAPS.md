# Runnable 02 — Capability-Gap Report (Turin, Runway, CMS)

This report evaluates Runnable 02 against real host embedding patterns from **Turin** (harness guide & `library/blocks`), **Runway**, and **CMS**.
**Executed tests** (verified in `runnable/tests.blood`) are listed separately from **sketches** (prospective patterns not yet wired to a live host).

---

## 1. Executed Probes (Verified in `runnable/tests.blood`)

| Probe | Desired Outcome | Smallest Script | Observed Limitation | Cheapest Remedy | Test |
|---|---|---|---|---|---|
| **Turin: Governed grant expiry** | Harness denies tool call after grant TTL expires as a **terminal** permission denial (not catchable by `else`), while recoverable app errors remain catchable. | `db.query("SELECT 1") else "fallback";` (when grant expired) | Works today via `Host.call` returning terminal `EsError.Runtime` vs recoverable `HostOut.failed`. However, `Host` interface currently takes a flat `(mod_name, fn_name, args)` rather than capability-scoped handles/objects. | Keep current flat `Host` for Section 1–14; design capability handles in Section 15 (Host & Module model). | `probes: Turin governed expiry...` (PASS) |
| **Turin: Delegated read-only DB** | Sub-harness receives read-only DB capability; `query` succeeds, `exec`/`write` fails terminally. | `db.query("ok"); db.exec("DROP");` | Works today via host dispatch policy; no language-level blocker. | Same as above (Section 15 capability-object binding). | `probes: ... delegated read-only DB...` (PASS) |
| **Turin: Isolated journal** | Two runs in the same host do not leak script state across runs; journal entries stay isolated per run. | `journal.append("step1");` | Works cleanly; `Vm.eval` / `Vm.run` isolates top-level frames and `Vm.gc()` reclaims 100% of request heap (`retained_after = 0 B`). | None needed. | `probes: ... isolated journal...` (PASS) |
| **Runway: Route handler** | Filter/transform request payload, compute summary with `match` + `->`, return JSON response object. | `items.filter(this.active).map(this.price).sum() -> fmt()` | Works cleanly. | None for core language. | `probes: ... Runway route...` (PASS) |
| **CMS: Publication rule** | Validate draft fields with `?? fail "..."`, return structured publish decision or recover with `else (err)`. | `let title = doc?.title ?? fail "missing title";` | Works cleanly; `else (err)` binds the failure string directly. | If hosts later want structured failure payloads (code + message + fields), `fail { code, message }` already passes any `Value` through `OP_FAIL` — only `err.code` conventions need documenting in Section 15. | `probes: ... CMS rule` (PASS) |

---

## 2. Sketches (Not Executed Against Live Hosts Yet)

| Domain | Desired Outcome | Smallest Script (Sketch) | Observed Limitation | Cheapest Remedy | Status |
|---|---|---|---|---|---|
| **Turin: Multi-block harness (`library/blocks`)** | Compose reusable harness blocks (e.g., `review_gate`, `budget_guard`, `tool_filter`) that register lifecycle hooks (`on_turn_start`, `on_tool_call`). | `import { budget_guard } from "blocks/budget"; export fn on_tool_call(ctx) { ... }` | Section 15 (module/import/export & host hook registration) is intentionally left open in this milestone. | Implement Section 15 static module graph + host-exported capability objects once Jayadeep finalizes host ABI. | Sketch |
| **Turin: Async / suspended tool calls** | Pause a harness script mid-`map` or mid-function while host performs an LLM/IO call, then resume without blocking an OS thread. | `tasks.map(fn (t) => llm.complete(t))` | Suspension is intentionally out of scope for this milestone. **Good news:** `CallbackIter` already eliminates native `exec_loop` recursion for all 7 array HOFs, so the entire VM execution state is flat (`frames`, `stack`, `recover_handlers`, `iters`). | Add a `Suspend` return variant to `exec_loop` when suspension is scheduled. | Sketch |
| **Implicit `this` inside nested function call** | Write `names.map(normalize(this))` without `fn (x) =>`. | `names.map(normalize(this))` | Leanest rule only auto-wraps arguments starting with `this`, `!this`, or `-this`. Writing `names.map(this -> normalize())` or `names.map(fn (x) => normalize(x))` works today. | Keep leanest rule unless real scripts hit this frequently; `this -> normalize()` already covers single-arg transforms cleanly! | Sketch |
| **Multi-field destructuring / rest params** | Unpack `let { id, name } = req.body;` in Runway routes. | `let { id, name } = req.body;` | Not in Runnable 02 core (kept compiler single-pass and small). Workaround: `let id = req.body.id; let name = req.body.name;`. | Defer unless real Runway/Turin scripts show significant friction. | Sketch |

---

## 3. Runway Migration Notes

Existing Runway site scripts were **not** modified. When migrating Runway to Runnable 02, update scripts for:
1. `const` / `var` → `let`
2. `===` / `!==` → `==` / `!=`
3. Single-quoted strings `'...'` and template backticks `\`...\`` → double-quoted strings `"..."` with `${...}`
4. `function f(x) { ... }` and `(x) => ...` → `fn f(x) { ... }` and `fn (x) => ...`
5. `for (let x of xs)` → `for (x in xs)`
6. `try { ... } catch (e) { ... }` / `throw` → `expr else (e) { return ...; }` / `fail`
7. `undefined` checks → `null` / `?.` / `??`
8. Reorder any hoisted helper functions so they are declared before use.
9. Replace ES-style `import { x } from "mod";` with top-level static imports (`import mod;` or `import mod/x;` / `import integrations/mail as m;`) before any other statement; pass per-request values (`req`, `user`, `env`) as read-only automatic host bindings via `compile_with(src, env_names)` + `Bindings` + `Vm.run_with`.
10. Declare unique host binding names to `compile_with`. For per-invocation values and dependencies, the last value supplied under the same name wins.


---

## 4. Future-Architecture Readiness & Risks (Section 11)

Assessed without implementing host extensions yet:

| Future Capability | Current Fit | Architectural Risk / Friction | Cheap Path Forward |
|---|---|---|---|
| **Host-injected bindings & static imports** | **Implemented (Approach A)** | Unified as read-only entry-function parameters (`compile_with` + `Bindings` + `Vm.run_with`, sparse `Program.bindings`/`Program.imports`, ordinary namespace objects via `Vm.namespace`). Zero new VM opcodes or GC roots. | Done in `host-bindings`. |
| **Opaque native resource values** | Good | `Value` is `@derive(Copy)`; no host-opaque variant yet. | Add `.Native(u32)` handle tag to `Value` without changing GC or `Value` size; keep resource cleanup host-managed. |
| **Native property & method dispatch** | Good | `OP_CALL_METHOD` preserves both `cid` (name) and `mid` (builtin id), so native dispatch can inspect `consts[cid]`. Minor Blood borrow friction: `vm.protos` cannot stay borrowed across a `mut vm` host call. | Pass `read_const_str` (or host-interned id) to a `Host` method-dispatch hook when receiver is `.Native(id)`. |
| **Host-requested script callbacks** | **Moderate risk** | The host can call `Vm.call(callee, args)` when the VM is idle. During `Host.call`, the VM sets `in_host`, and `Vm.check_idle()` blocks synchronous re-entry from inside a host function. | Investigate VM-managed callbacks through a common mechanism with host-controlled suspension. |
| **Lightweight script composition** | Good | Multiple `LoadedProgram`s coexist on one `Vm` with GC-tracked closure lifetimes, but there is no module export table yet. | Layer a small module-export map over `LoadedProgram` in Section 15. |
| **Host-controlled suspension & resumption** | **Moderate risk** | Script execution state is stored in `frames`, `stack`, `recover_handlers`, and `iters`. `Host.call` itself is synchronous, and `run_host_iter` loops on the native stack when a host function is passed to an array callback method. | Investigate a common VM-managed mechanism for native-to-script callbacks and host-controlled suspension; the iteration and host-call paths would need to return control to that mechanism. |

**Readiness verdict:** **Ready for host-extension design.** Core semantics, bounded VM-accounted memory/GC, zero-preallocation VM footprint, compiled-program/closure lifetimes, and compiled method dispatch are in place. The existing non-reentrant execution model remains unchanged. Before any implementation of VM-managed native-to-script callbacks or host-controlled suspension, a separate design brief will be provided.

## 5. Testing and Size Notes

- **Fuzzer coverage:** The external fuzzer generates and mutates current Runnable 02 syntax, using a corpus seeded from the conformance scripts. It retains a smaller set of malformed, rejected-syntax, resource-limit, and deep-nesting cases. See `MEASUREMENTS.md` section 10 for results.
- **Memory cap:** The VM memory cap covers VM-accounted memory only; see [`README.md`](README.md#memory-cap) for allocations outside it.
- **Binary size:** Under Blood `0.0.30`, the plain host incremental footprint is **200,704 B (196 KiB)** relative to `min_host_without` (71,936 B); `min_host_with_bindings` is **212,992 B (208 KiB)**. Historical `0.0.28` and `host-plain` figures remain in [`MEASUREMENTS.md`](MEASUREMENTS.md).


## 6. Host-Value Lifetime & Memory Notes (`mem-10k` + `host-lifetime`)

- **Host-value rooting & deterministic cross-VM protection (resolved):** Mandatory `linear struct Scope` (`Vm.enter_scope` / `Vm.exit_scope`; wrong-owner/out-of-order closure poisons the VM, clears its scopes, and makes later public calls fail instead of trapping) plus automatic internal scopes in `namespace`, `run_with`, `eval_with`, and `Host.call` close all six collection windows and independently root values extracted via `obj_get`/`get`. Host-facing 24-byte `HostValue` carries deterministic 64-bit VM ownership while internal `Value` stays 16 B with 0% hot-path overhead; slots reaching `MAX_LIVE_GEN` (`0xFFFFFFFD`) are permanently retired instead of overflowing/trapping.
- **Collection strategy for warm VM reuse:** Host-controlled `vm.gc_if_grown(65536)` collects conditionally once 64 KiB of new garbage accumulates above the surviving live working set (`live_after_gc`), keeping 500 warm VMs at 61 MiB RSS (10× below threshold-only 609 MiB) with 100% allocator RSS reuse and without penalizing tiny scripts.
- **Immutable compiled-program sharing (deferred):** Each VM currently clones compiled bytecode/constants (~5.1 KiB RSS/VM at 1 KiB, ~31 KiB at 10 KiB, ~133 KiB at 50 KiB). Sharing via Blood's `std.sync.Shared<Program>` is feasible but would make `Vm` linear and complicate `exec_loop` proto dispatch; deferred until multi-VM scale (>100 VMs × >10 KiB programs) justifies it.


## 7. Native Resources — Deferred & Unresolved Limitations (`native-resources`)

- **Deferred to later milestones:**
  - Script callbacks invoked from inside native methods (e.g. `stream.onChunk(fn(c) { ... })`; `in_host` non-reentry guard currently rejects re-entry).
  - Suspension / async native calls.
  - Native iteration (`for (x in res)` / `for (k, v in res)` currently fail cleanly on native values).
- **Host-backed memory outside VM cap:** `Limits.max_memory_bytes` accounts for the VM-side native slot (`NATIVE_SLOT_COST = 24 B`), not host-allocated buffers (e.g. decoded image pixels). Hosts enforce their own resource count and byte limits (demonstrated in `examples/native_resources/guard.blood`).
- **No GC finalizers:** Sweeping an unreachable native slot frees only the VM slot and does not call back into the host. Hosts must revoke and free request-scoped resources explicitly (e.g. via `defer` / invocation cleanup guard).
- **No bound method extraction:** `let f = res.method` calls `native_get("method")`, which hosts should reject; scripts wrap in a function when passing a native method as a callback.
