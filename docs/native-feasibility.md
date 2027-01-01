# Runnable Native Resources — Technical Feasibility Investigation

- **Baseline:** `main` at `30cf637` (post host-lifetime & scope-hardening milestones)
- **Toolchain:** Blood `0.0.30` (`#b47e811c`, store vintage `#0a10e4f8`)
- **Scope:** Technical feasibility, representation/dispatch measurements, API comparison, and architectural recommendations. No changes made to `main`. Isolated prototypes live under `/workspace/runnable-lang02/native-feasibility/`.

---

## Executive Summary & Recommendation

**Recommended approach:** **Dedicated opaque `Value.Native(u32, u32)` dispatched through extended `Host` service methods** (`native_get`, `native_set`, `native_call`), with **host-owned resource storage** keyed by `(type_id: u16, host_id: u64)`, **explicit revocation** (`Vm.native_revoke`) for invocation-scoped and closeable resources, and **deferred** first-class method extraction and GC finalizers.

Why this wins on Runnable's priorities (simplicity, performance, small binary size, predictable resource usage, DX):
1. **`Value` stays 16 B** (verified with Blood `0.0.30` `std.mem.size_of`) and **`HostValue` stays 24 B**.
2. **Zero new bytecode opcodes** — reuses `OP_GET_PROP`, `OP_SET_PROP`, `OP_PREP_METHOD`, and `OP_CALL_METHOD`.
3. **Ordinary-object hot path is unaffected** (`prop_rw_50k`: +0.1% to +1.7%, within measurement noise).
4. **Zero-allocation method chaining** (`res.status(201).header("x", "1").body("ok")`) is **~4.1× faster** than rebuilding ordinary objects of `HostFn`s (~122 ns/call vs ~500 ns/call) and allocates **0 B** of intermediate Runnable objects.
5. **Reuses 100% of existing lifetime/safety machinery:** `Scope`, `Handle`, `HostValue` 64-bit VM ownership, odd/even `u32` generations, `MAX_LIVE_GEN`/`RETIRED_GEN` slot retirement, and `Heap.mark_sweep`.
6. **Measured incremental binary cost:** **+4,096 B** stripped file size (+3.1–3.5 KiB `.text`) under `--release --opt z --lto full --strip-blame` against `min_host_without` (71,936 B) for hosts that do not even use native resources (plain host: 196 KiB → 200 KiB; bindings host: 208 KiB → 212 KiB).

---

## Nearly-Free vs. Heavy Machinery Split

| Category | Capability | Why | Est. / Measured Cost |
|---|---|---|---|
| **Nearly free** (fits current architecture) | `Value.Native(u32, u32)` + `NativeSlot { type_id: u16, flags: u16, host_id: u64 }` | Fits in 16 B `Value`; mirrors `Object`/`Array`/`Str` tables in `Heap` | **0 B** `Value` growth; 24 B/resource slot (+4 B gen) |
| **Nearly free** | Reusing `OP_GET_PROP`, `OP_SET_PROP`, `OP_PREP_METHOD`, `OP_CALL_METHOD` | All 4 opcodes already exist and carry `cid: u16` (name constant) | **0** new opcodes; **+4,096 B** stripped (+3.1–3.5 KiB `.text`) measured |
| **Nearly free** | `Host` service default methods (`native_get`, `native_set`, `native_call`) | Blood `service` defaults require zero boilerplate from non-native hosts | **0 B** host boilerplate; LTO strips unused defaults |
| **Nearly free** | Zero-alloc method chaining (`return call.recv`) | `OP_PREP_METHOD` leaves `.Native` on stack; `NativeCall.recv` passes it through | **0 B** per chained call; **~4.1× faster** than object rebuilding |
| **Nearly free** | Deterministic stale/cross-VM rejection & explicit `Vm.native_revoke` | Reuses `HostValue.owner`, `native_gens`, `RETIRED_GEN`, `Heap.is_live` | **1 array load + u32 eq** on `.Native` arms only |
| **Nearly free** | Invocation-scoped & VM-lifetime resource cleanup | Host owns backing state; `defer vm.native_revoke(res)` on request exit | **0** GC finalizer machinery; deterministic teardown |
| **Moderate machinery** | First-class extracted native methods (`let f = res.header; f("a", "b")`) | Needs `Value.BoundNative(u32, u32)`, `BoundNativeObj` table, GC tracing of `recv`, `OP_CALL` + `run_host_iter` arms | Est. **+2–4 KiB** `.text`; 24 B/bound method; GC tracing edge |
| **Moderate machinery** | Compile-time host method IDs (`mid` > 30) | Needs host method schema passed to `compile_with` and kept in sync with runtime | Est. **+1–2 KiB** `.text`; API coupling for ~3–5 ns/call savings |
| **Heavy machinery** | GC-driven automatic finalization (`native_drop` on sweep) | Needs dead-slot queue drained outside `mark_sweep`, re-entrancy guards, non-deterministic timing | Est. **+2–3 KiB** `.text`; subtle ordering/lifetime hazards |
| **Heavy machinery** | Host-requested script callbacks & suspension across native calls | Requires lifting `vm.in_host` (`check_idle`), explicit frame/continuation state machine, resuming `CallbackIter` | Major milestone (separate design brief) |

---

## Detailed Answers to the 9 Questions

### 1. Can an opaque native resource reference fit within the existing 16-byte internal `Value` without increasing its size?

**Yes.** Verified directly with Blood `0.0.30` `std.mem.size_of<T>()` (`/workspace/runnable-lang02/native-feasibility/exp_sizes/main.blood`):

| Type | Blood `0.0.30` `size_of` | Notes |
|---|---:|---|
| Current `Value` (`runnable/value.blood:98`) | **16 B** | 12 variants; `Num(f64)` sets 8-byte alignment |
| `Value` + `Native(u32, u32)` | **16 B** | **+0 B** — identical layout to `Str`/`Array`/`Object`/`Closure` |
| `Value` + `Native(u32, u32)` + `BoundNative(u32, u32)` | **16 B** | **+0 B** |
| `Value` + `Native(u32, u32, u32)` | **16 B** | **+0 B** (1 B tag + 3 B pad + 12 B payload = 16 B) |
| `Value` + `Native(u16, u16, u32)` | **16 B** | **+0 B** (inline `type_id` possible if desired) |
| `HostValue { owner: u64, raw: Value }` | **24 B** | **+0 B** |
| `NativeSlot { type_id: u16, flags: u16, host_id: u64 }` | **16 B** | + 4 B in `native_gens: Vec<u32>` = **20 B** raw (~24 B accounted) |

**Recommendation:** Use `Native(u32, u32)` = `(slot_id, gen)`, matching `Str(u32, u32)`, `Array(u32, u32)`, `Object(u32, u32)`, and `Closure(u32, u32)` (`runnable/value.blood:102-105`). Store `type_id: u16`, `flags: u16`, and `host_id: u64` in `Heap.natives: Vec<NativeSlot>`. Keeping `type_id` and `host_id` in the heap slot (rather than inlining a `u32` host ID into `Value`) allows a full 64-bit `host_id` (enough for generational host handles or `std.hot` opaque IDs) and lets `native_revoke` invalidate every copy of the `Value` in O(1) via `native_gens[slot_id]`.

---

### 2. Can native property reads, property writes, and method calls reuse existing bytecode instructions? What overhead does this add to ordinary objects?

**Yes — zero new opcodes are required.** All four relevant opcodes already carry the exact operands needed:

- **`OP_GET_PROP`** (`runnable/bytecode.blood:41`, `runnable/vm.blood:1895`): operand `cid: u16` (constant-pool index of property name `str`). Currently matches `obj` against `.Object`, `.Array`, `.Str`, `_`. Adding a `.Native(nid, _)` arm after `.Object` (or after `.Null`) routes property reads to `Host.native_get`.
- **`OP_SET_PROP`** (`runnable/bytecode.blood:42`, `runnable/vm.blood:1921`): operand `cid: u16`. Currently checks `if obj is .Object(oid, _) { ... } else { fail ... }`. Placing `else if obj is .Native(nid, _)` in the `else` branch adds **literally zero instructions to the ordinary-object fast path**.
- **`OP_PREP_METHOD`** (`runnable/bytecode.blood:52`, `runnable/vm.blood:2098`): operand `cid: u16`. Currently executes `if recv is .Object(oid, _) { ... }` and replaces `recv` on the stack with the resolved closure/`HostFn` *only* for ordinary objects. For `.Native`, `OP_PREP_METHOD` is naturally a no-op, leaving the `.Native` receiver on the stack at `start - 1` right below `args[0..argc]` — identical to `.Array` and `.Str`!
- **`OP_CALL_METHOD`** (`runnable/bytecode.blood:53`, `runnable/vm.blood:2113`): operands `cid: u16`, `mid: u8`, `argc: u8`. Currently checks `.Closure` and `.HostFn` (resolved object methods) first, then `.Array` callbacks, then `call_builtin`. Adding `if recv is .Native(nid, _)` *after* `.Closure` and `.HostFn` adds **zero** branches to ordinary-object method calls and one tag check before array/string builtins.

*(Note: `OP_GET_INDEX` / `OP_SET_INDEX` at `vm.blood:1945` could optionally also dispatch `.Native` for map-like resources such as `headers["content-type"]`, at zero cost to `.Array`/`.Object`/`.Str` since it sits in the final match arm.)*

**Measured ordinary-object hot-path overhead** (isolated Blood `0.0.30` `--release` benchmark in `/workspace/runnable-lang02/native-feasibility/`, `prop_rw_50k`, 2 × 7 runs interleaved):
- Baseline `30cf637`: min `11.12 ms`, median `11.48 ms`
- With `.Native` arms in `OP_GET_PROP`, `OP_SET_PROP`, `OP_CALL_METHOD`: min `11.13 ms`, median `11.68 ms`
- **Delta:** **+0.1% min / +1.7% median** (within machine noise; placing `.Native` inside the `match obj` arm after `.Object` in `OP_GET_PROP` eliminates even the extra pre-check).

---

### 3. Can the existing built-in method ID optimization (`mid: u8`) be extended to host-defined methods without a global runtime string interner?

**Yes, technically — but you almost certainly shouldn't do it in v1.**

In `runnable/compiler.blood:843` and `runnable/bytecode.blood:255`, `OP_CALL_METHOD` emits both `cid: u16` (the constant-pool string) and `mid: u8` (built-in method ID `1..30`, with `0 = MID_UNKNOWN`). IDs `31..255` (225 slots) are free.

Options without a global runtime interner:
1. **Option 1 (Recommended for v1) — Dispatch on `cid` string view directly:** `OP_CALL_METHOD` already has `cid: u16`. In Blood `0.0.30`, `str` is 24 B with <=23 B inline SSO, so virtually every method name (`"status"`, `"header"`, `"body"`, `"query"`) copies with **zero heap allocation**. Matching `match call.name { "status" => ..., ... }` in the host costs ~2–5 ns, which is <4% of the ~122 ns host-boundary call cost (step charge, `in_host`, `Scope`, `Host.native_call`, mutex/host work).
2. **Option 2 — Compile-time host method schema:** Pass an optional `method_names: Vec<str>` to `compile_with` so the compiler assigns `mid = 31 + idx` (up to 225 methods). Avoids a runtime interner completely, but couples compiled `Program`s to a specific host method-ID table version (fragile if programs are cached or compiled independently of host setup).
3. **Option 3 — Per-`Proto` inline cache:** Overkill for native calls; adds memory and VM complexity for negligible gain.

**Verdict:** Stick with Option 1 (`cid` string dispatch). Keep `mid: u8` exclusively for language built-ins unless profiling a real host workload ever shows method-name matching taking >5% of call time.

---

### 4. Can Blood's type system, effects, services, generics, or other language facilities simplify registering and dispatching native resource operations?

Blood `0.0.30`'s strengths and constraints point clearly to one idiomatic design:

- **`service Host` + `layer` (Big win):** Extending `pub service Host` (`runnable/host.blood:13`) with default methods (`native_get`, `native_set`, `native_call`) is far cleaner than a JS/Lua C-style vtable registry. Hosts that don't use native resources implement nothing; hosts that do provide a stateful `layer` holding `Shared<Mutex<...>>` or `std.cell.Cell` state. Multiple resource types compose naturally via `type_id` routing or helper modules.
- **Why Blood's second-class closures rule out a per-method closure registry:** In Blood (`ownership.md` rule 13), capturing closures (`T -> R`) are second-class and **cannot** be stored in a `Vec` or struct field — only non-capturing function pointers (`fn(T) -> R`) can be stored. A `vm.register_method("status", |vm, args| ...)` API that captures host state is therefore impossible without an explicit `ctx` pointer/ID, which is strictly clunkier than a `Host` service `layer`.
- **Why `Vm` should NOT be generic (`Vm<H>`):** Making `Vm` generic over a host trait would monomorphize the entire 2,500-line `exec_loop` per host type, inflating compile times and binary size, and breaking Runnable's clean `Host` service decoupling. Keep `Vm` non-generic and use Blood generics **on the host side** (e.g., a generic `ResourceTable<T>` helper).
- **`@sealed` (Blood `0.0.29`):** Can be applied to `HostValue`, `Scope`, `Handle`, and any new `NativeTypeId` wrapper to make sealing explicit, though `priv` fields already prevent external construction/destructuring.
- **`linear struct`:** Useful on the host side for an optional RAII revocation guard (`let guard = vm.native_guard(res)`; `defer vm.revoke_guard(move guard)`) so an invocation-scoped resource cannot be forgotten on early `?` return — while keeping `HostValue` `@derive(Copy)` for ergonomic script & `Bindings` use.

---

### 5. Can resource identity, ownership, and stale-reference protection reuse the existing scope, handle, and generation infrastructure?

**Yes — virtually 100% reuse.**

- **Identity & equality:** `Value.Native(id, gen)` uses `strict_eq`: `x == y && gx == gy` (`value.blood:597`), giving reference identity (`res == res` is `true`, two distinct resources are `false`) with zero host calls.
- **Cross-VM ownership:** `HostValue { owner: vm.id, raw: Value.Native(id, gen) }` (`vm.blood:152`) deterministically rejects any native reference passed to a different `Vm` via `unwrap_host`.
- **GC rooting:** `Value.is_heap` returns `true` for `.Native(_, _)`, so `Vm.native_val` requires an active `Scope` (16 B root, refunded on `exit_scope`), `Vm.retain`/`get`/`release` work identically via `Handle` (32 B), and `Heap.mark_sweep` traces `.Native` slots alongside objects/arrays/strings/closures.
- **Stale-reference protection & slot retirement:** `Heap.native_gens: Vec<u32>` uses the exact same odd=live / even=dead scheme and `MAX_LIVE_GEN` (`0xFFFFFFFD`) → `RETIRED_GEN` (`0xFFFFFFFE`) retirement (`value.blood:169`).
- **One new invariant to watch:** Today `exec_loop` never calls `Heap.is_live` on `.Object`/`.Array`/`.Str` because a reachable script value can never be dead. With **explicit revocation** (`Vm.native_revoke`), a script closure *can* still hold a `.Native(id, g)` after the host revoked it. Therefore, the `.Native` arms of `OP_GET_PROP`, `OP_SET_PROP`, and `OP_CALL_METHOD` must check `if !vm.heap.is_live(obj) { fail vm.rt_err("stale native resource") }`. This costs 1 bounds check + 1 `u32` compare **only** on `.Native` operations — zero cost on ordinary objects.

---

### 6. What are the simplest alternatives for managing native resource lifetimes (invocation-scoped, persistent, automatic cleanup)?

Three clean, progressively heavier tiers:

1. **Tier 1 — Invocation-scoped resources with explicit revocation (Simplest; covers HTTP `req`/`res`, request-scoped DB tx):**
   - Host creates backing state in its request handler / `Host` layer, calls `let res = vm.native_val(TYPE_RES, id)?` inside the invocation's `Scope`, runs `vm.run_with(prog, b)?`, and revokes on exit via `defer vm.native_revoke(res)` (or a scope-bound revocation token).
   - If the script stashed `res` in a closure and a later invocation calls it, `is_live` catches the bumped generation and fails cleanly with `"stale native resource"`.
   - **Zero GC finalizers, deterministic O(1) teardown at request end.**

2. **Tier 2 — Persistent resources with explicit `close()` (Covers DB pools, KV stores, loggers):**
   - Host creates the resource once, retains it (`let h = vm.retain(db)?`) or injects it into invocations, and keeps backing state alive for the VM's lifetime (or until `db.close()` calls `vm.native_revoke` and drops the host resource).
   - **Still zero GC finalizers.**

3. **Tier 3 — GC-driven automatic cleanup / finalization (Defer unless needed):**
   - Only needed if scripts can dynamically *construct* unbounded native resources (e.g., `let f = fs.open(...)`) without calling `.close()`.
   - *How it would work safely:* During `Heap.mark_sweep`, never invoke `Host` callbacks (the heap is mid-sweep!). Instead, append swept `(type_id, host_id)` pairs to `vm.dead_natives: Vec<(u16, u64)>` and let the host drain them via `vm.drain_dead_natives()` (pull model — simplest, non-reentrant, works without `Host` service in `Vm.gc`) or via a post-GC `Host.native_drop` hook.
   - *Downside:* Non-deterministic timing (an unclosed FD or transaction sits open until GC runs). Prefer Tier 1 + Tier 2 first, and if Tier 3 is ever added, use the **pull model** (`vm.drain_dead_natives()`) so `Vm.gc()` never needs `needs { Host }` or re-entrancy!

---

### 7. Can native resources support method chaining without allocating intermediate Runnable objects or closures?

**Yes — completely zero-allocation.**

Because `OP_PREP_METHOD` leaves `.Native(nid, g)` on the stack at `start - 1` and `NativeCall` passes `recv: HostValue` to `Host.native_call`, a mutating/builder method simply mutates host state and returns `call.recv`. No new `ObjectObj`, no `HostFn` array, no `NativeSlot`, and no new `Scope` root is allocated!

**Measured in Blood `0.0.30` (`--release`, 5,000 × 3-call chains `res.status(201).header("x", "1").body("ok")` = 15,000 calls):**

| Approach | Median (5k chains) | Per method call | Extra Runnable heap allocs | GC cycles triggered |
|---|---:|---:|---:|---:|
| **Approach A:** Ordinary object + `HostFn` namespace rebuilt per chain step | ~7.53 ms | ~502 ns | +1.22 MiB (75k objects) | 1 |
| **Approach B:** Opaque `Value.Native` returning `call.recv` | **~1.83 ms** | **~122 ns** (**4.1× faster**) | **0 B** (only script `OP_CONST` string literals) | **0** |

---

### 8. What would be required to support extracting a native method as a first-class function?

For scripts to write `let set_hdr = res.header; set_hdr("x", "1");` or `items.map(out.write)`:

- **Option 1 (Recommended for v1) — Defer; use arrow wrappers in scripts:** `OP_GET_PROP` on `.Native` only reads properties. Scripts that need a first-class function write `fn(k, v) => res.header(k, v)` (or `items.map(fn(x) => out.write(x))`), which already works today with zero VM changes!
- **Option 2 — Dedicated `Value.BoundNative(u32, u32)`:**
  - Fits in 16-byte `Value` (verified above).
  - Needs a `BoundNativeObj { recv: Value, method: str }` table + `bound_gens: Vec<u32>` in `Heap` (~24–48 B per extracted method).
  - `Heap.mark_sweep` must push `bound.recv` onto the mark worklist so the underlying native resource stays alive while the bound function is reachable.
  - `OP_CALL` (`vm.blood:2068`) and `OP_CALL_METHOD` + `CallbackIter` (`run_host_iter`, `vm.blood:1055`) must add a `.BoundNative` arm that checks `is_live(bound.recv)` and invokes `Host.native_call`.
  - Host opts in by returning `vm.bind_native(recv, "header")?` from `Host.native_get`.
  - **Estimated cost:** +2–4 KiB `.text`, ~48 B/extracted method, extra GC & `CallbackIter` paths. Only worth building if real scripts hit significant friction writing `fn(x) => res.m(x)`.

---

### 9. What implementation decisions affect future host-requested script callbacks and suspension?

Grounded in `vm.blood`:
- **Non-reentrant guard:** `vm.in_host: bool` (`vm.blood:105`) + `Vm.check_idle` (`vm.blood:840`).
- **Execution state:** `vm.stack`, `vm.frames`, `vm.recover_handlers`, `vm.iters: Vec<CallbackIter>` (`run_host_iter` at `vm.blood:1055`).

**Decisions to make now so future callbacks & suspension stay clean:**
1. **Keep `NativeSlot` purely data (`type_id: u16, host_id: u64`), never borrowed host pointers:** If a native method later suspends (e.g., `let row = db.query("...")`), `exec_loop` can return a `Suspended` state and park the `Vm` without pinning any Blood stack borrows.
2. **Keep `Vm` non-linear:** Do not store `linear` Blood resources (like `std.os.Fd` or `std.sync.Shared`) inside `Vm`. Keeping real resources in the host (keyed by `host_id`) ensures a suspended `Vm` can be stored freely in a host `Vec` or `Map`.
3. **Keep `recv` and `args` on `vm.stack` across all native calls:** Just like `call_host` (`vm.blood:815`), `OP_CALL_METHOD` already leaves `recv` and `args` on `vm.stack` while `Host.native_call` runs; `OP_GET_PROP` and `OP_SET_PROP` should push `obj` (and `val`) onto `vm.stack` before calling `Host.native_get`/`native_set` so GC during a future re-entrant callback or suspension always traces them.
4. **Keep `HostOut` as the internal return envelope:** Today `HostOut { val: Value, failed: bool }` (`vm.blood:60`) wraps `Host.call` results. Using the same `HostOut` for native calls means adding a future `.Suspend(token)` or `.InvokeScript(fn_val, args)` variant affects one dispatch point.
5. **Forbid suspension inside property reads/writes (`native_get`/`native_set`):** Property access occurs mid-expression (`a.x + b.y`) and in compound assignments (`res.count += 1`). Restricting future suspension to method/function calls (`OP_CALL`, `OP_CALL_METHOD`) keeps the continuation state machine dramatically simpler.

---

## Architecture Comparison: (A) Ordinary Objects vs. (B) Dedicated `Value.Native` vs. (C) Blood Alternatives

| Dimension | (A) Ordinary Object + `HostFn`s | (B) Dedicated `Value.Native(u32, u32)` *(Recommended)* | (C) Generic `Vm<H>` / Trait Registry |
|---|---|---|---|
| **`Value` size** | 16 B | **16 B** | 16 B |
| **Per-resource VM memory** | ~200–400 B (`ObjectObj` + N keys + N `HostFn`s) | **~24 B** (16 B `NativeSlot` + 4 B gen + overhead) | ~24 B |
| **Dynamic property get/set** (`req.path`, `res.status = 201`) | **No** (must eagerly snapshot all fields into object properties!) | **Yes** (lazy on-demand via `native_get`/`native_set`) | Yes |
| **Multi-instance identity** (`db1.query()` vs `db2.query()`) | **Awkward** (`HostCall` has no `recv`; needs distinct `HostFn` per instance or wrapper closures) | **Native** (`NativeCall.host_id` + `call.recv`) | Native |
| **Zero-alloc method chaining** | **No** (rebuilding object = 4.1× slower + GC churn; caching requires `Handle` per instance) | **Yes** (`return call.recv`, 0 B alloc, ~122 ns/call) | Yes |
| **Explicit revocation** | **No** (object & `HostFn`s stay callable forever unless host checks every call) | **Yes** (`Vm.native_revoke` invalidates in O(1)) | Yes |
| **JSON.stringify / Object.keys** | Exposes internal `HostFn` keys (omitted in JSON, visible in `Object.keys`) | Cleanly opaque (`type(x) == "native"`, omitted in JSON) | Cleanly opaque |
| **Binary size delta** (stripped, vs `min_host_without` 71,936 B) | **+0 B** | **+4,096 B** measured (+3.1–3.5 KiB `.text`) | **Est. +15–40 KiB** per host monomorphization |
| **Host DX in Blood 0.0.30** | Good for static modules (`mail.send`); painful for stateful instances | **Excellent** (stateful `Host` layer + typed host table) | Heavy generic plumbing everywhere |

**Takeaway:** Keep **(A) `Vm.namespace`** for *stateless capability modules* (`import mail; mail.send(...)`), where it is already ideal and zero-overhead. Use **(B) `Value.Native`** for *stateful, lazy, revocable, or chainable native resources* (`req`, `res`, `db`, `tx`, `kv`, `stream`).

---

## Illustrative Blood 0.0.30 APIs

### 1. Runnable Engine Side (`runnable/host.blood` & `runnable/vm.blood`)

```blood
namespace runnable

pub struct NativeCall {
    pub recv: HostValue,
    pub type_id: u16,
    pub host_id: u64,
    pub name: str,
    pub args: Vec<HostValue>,
}

pub service Host default Host.Strict {
    fn call(_call: HostCall, mut _vm: Vm) -> HostValue fails { EsError } { HostValue.null() }
    fn native_get(_type_id: u16, _host_id: u64, _prop: str, mut _vm: Vm) -> HostValue fails { EsError } { HostValue.null() }
    fn native_set(_type_id: u16, _host_id: u64, _prop: str, _val: HostValue, mut _vm: Vm) fails { EsError } {
        fail EsError.Runtime { msg: "native resource does not support property writes", line: 0u32, func: "<native>", trace: [] }
    }
    fn native_call(_call: NativeCall, mut _vm: Vm) -> HostValue fails { EsError } {
        fail EsError.Runtime { msg: "unknown native method", line: 0u32, func: "<native>", trace: [] }
    }
}

// On Vm:
// pub fn Vm.native_val(mut vm: Vm, type_id: u16, host_id: u64) -> HostValue fails { EsError }
// pub fn Vm.native_revoke(mut vm: Vm, v: HostValue) fails { EsError }
// pub fn Vm.native_info(vm: Vm, v: HostValue) -> Option<(u16, u64)> fails { EsError }
```

### 2. Host Side (e.g., Runway HTTP Handler in Blood `0.0.30`)

```blood
const TYPE_REQ: u16 = 1u16
const TYPE_RES: u16 = 2u16

priv layer RunwayHost(req: Shared<Mutex<HttpReq>>, res: Shared<Mutex<HttpRes>>): runnable.Host {
    fn native_get(type_id: u16, _host_id: u64, prop: str, mut vm: runnable.Vm) -> runnable.HostValue fails { runnable.EsError } {
        if type_id == TYPE_REQ {
            return match prop {
                "method" => vm.str_val(req.with_mutex { r => r.method.clone() })?,
                "path"   => vm.str_val(req.with_mutex { r => r.path.clone() })?,
                _        => runnable.HostValue.null(),
            }
        }
        if type_id == TYPE_RES && prop == "status" {
            return runnable.HostValue.num(res.with_mutex { r => r.status.to_f64() })
        }
        runnable.HostValue.null()
    }

    fn native_call(call: runnable.NativeCall, mut vm: runnable.Vm) -> runnable.HostValue fails { runnable.EsError } {
        if call.type_id == TYPE_RES {
            match call.name {
                "status" => {
                    let Some(code) = call.args.get(0)?.as_num() else { fail vm.fail_app(vm.str_val("status expects number")?) }
                    res.with_mutex { r => r.status = code.to_u64() }
                    return call.recv   // zero-alloc chaining!
                }
                "header" => {
                    let k = vm.as_str(call.args[0])?
                    let v = vm.as_str(call.args[1])?
                    res.with_mutex { r => r.set_header(move k, move v) }
                    return call.recv   // zero-alloc chaining!
                }
                "body" => {
                    let b = vm.as_str(call.args[0])?
                    res.with_mutex { r => r.body = move b }
                    return call.recv
                }
                _ => fail runnable.EsError.Runtime { msg: "unknown response method '${call.name}'", line: 0u32, func: "<native>", trace: [] },
            }
        }
        runnable.HostValue.null()
    }
}

// Per-request invocation (deterministic cleanup, zero GC finalizers):
let s = vm.enter_scope()
defer vm.exit_scope(move s)
let req_v = vm.native_val(TYPE_REQ, req_id)?
defer { let _ = try vm.native_revoke(req_v) }
let res_v = vm.native_val(TYPE_RES, res_id)?
defer { let _ = try vm.native_revoke(res_v) }
let b = runnable.Bindings.new()
b.inject("req", req_v)
b.inject("res", res_v)
let _ = vm.run_with(route_prog, b)?
```

### 3. Script Side (Runnable)

```runnable
// Lazy property reads on req + zero-alloc method chaining on res:
let user = req.header("x-user") ?? "anon";
if (req.path.startsWith("/admin") && user != "admin") {
    res.status(403).header("content-type", "text/plain").body("forbidden");
} else {
    res.status(200)
       .header("content-type", "application/json")
       .body(JSON.stringify({ ok: true, user: user }));
}
```

---

## Challenging the Assumptions

1. **Do you actually need property *writes* (`res.status = 201`) on native resources?**
   - Methods (`res.status(201)`) already support chaining, validation, multi-arg updates, and clear failure semantics. Supporting `OP_SET_PROP` on native resources is cheap (~0.5 KiB `.text`, 0 hot-path cost), so it's easy to include if wanted, *but* encouraging read-only properties + mutating methods avoids ambiguous semantics like `res.headers.x = "1"` (mutating a returned copy vs. live proxy).
2. **Do you actually need GC-driven automatic cleanup (finalizers) in v1?**
   - For Runway (HTTP `req`/`res`), Turin (governed tool handles, journals), and CMS rules, nearly 100% of resources are either **invocation-scoped** (revoked via `defer vm.native_revoke`) or **VM-lifetime** (DB/KV pools). GC finalization is non-deterministic, adds a dead-slot drain queue, and encourages scripts to leak scarce OS resources until GC happens. **Skip GC finalizers in v1**; add a pull-based `vm.drain_dead_natives()` only if script-created dynamic resources prove necessary.
3. **Do you actually need first-class native method extraction (`let f = res.header`) in v1?**
   - `fn(k, v) => res.header(k, v)` already works with zero VM machinery. Defer `Value.BoundNative` until real scripts show genuine ergonomic pain.
4. **Do you actually need host method ID interning (`mid` > 30)?**
   - At ~122 ns/native call, a 3 ns inline-SSO string `match` in Blood is noise (~2.5%). Extending `mid` couples compiled bytecode to host method tables for no measurable win.
5. **Should `type(native_val)` return `"native"` or a host-supplied type name (e.g. `"HttpResponse"`)?**
   - Returning a fixed `"native"` keeps `Value.type_name` (`value.blood:568`) pure, `Copy`, and zero-allocation. If scripts need to distinguish resource kinds, a `res.kind` property or `Host.native_type_name` can be added trivially without complicating `Value.type_name`.
6. **What about `OP_GET_INDEX` (`headers["x-id"]`)?**
   - Worth considering in the design brief: adding a `.Native` arm to `OP_GET_INDEX` is nearly free (zero cost to arrays/objects/strings) and makes map-like native views (`req.headers["authorization"]`) feel natural without forcing eager object conversion.

---

## Summary of Measurements (Blood `0.0.30`)

All isolated experiments are reproducible under `/workspace/runnable-lang02/native-feasibility/`:
- **Representation sizes (`exp_sizes`):** `Value` = **16 B** (+0 B with `Native(u32, u32)` and even with `BoundNative(u32, u32)`); `HostValue` = **24 B** (+0 B); `NativeSlot` = **16 B** (+4 B gen = 20 B raw, 24 B accounted).
- **Binary size (`--release --opt z --lto full --strip-blame`, stripped, vs `min_host_without` = 71,936 B):**
  - Plain host (`host_plain`): `272,640 B` (196 KiB inc) → **`276,736 B`** (**200 KiB inc**, **+4,096 B** file / `+3,504 B` `.text`).
  - Bindings host (`host_bind`): `284,928 B` (208 KiB inc) → **`289,024 B`** (**212 KiB inc**, **+4,096 B** file / `+3,056 B` `.text`).
  - Full native host (`host_native`, including host's own `Shared<Mutex<ResState>>`): `313,600 B` (`.text` `237,372 B`; ~20 KiB of the host delta is `std.sync.Mutex`/`Shared` in the host binary, not Runnable).
- **Ordinary-object hot path (`prop_rw_50k`, `--release`):** `11.12 ms` min base vs `11.13 ms` min with `.Native` arms (**+0.1% min / +1.7% median**, within noise).
- **Method chaining (`chain_native_5k` vs `chain_obj_alloc_5k`, 15,000 chained calls):** **~1.83 ms** (~122 ns/call, 0 intermediate objects, 0 GC) vs **~7.53 ms** (~502 ns/call, +1.22 MiB intermediate objects, 1 GC) — **~4.1× faster**.
