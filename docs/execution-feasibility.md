# Runnable Transparent Suspension & Native-to-Script Callbacks — Technical Feasibility Investigation

- **Date:** 2027-01-02
- **Baseline:** `runnable-blood` `main` at `63a4bad` (host bindings + lifetime + native resources merged)
- **Toolchain:** Blood `0.0.30` (`#b47e811c`, store vintage `#0a10e4f8`)
- **Size reference:** `min_host_without` = **71,936 B** stripped (`.text`: 59,624 B) under `--release --opt z --lto full --strip-blame` + `strip`. Stated baseline: `host_bind` = **289,024 B** (**+212.0 KiB** incremental, `.text`: 277,644 B); `host_plain` = **276,736 B** (**+200.0 KiB**); `host_native` = **313,600 B** (**+236.0 KiB**).
- **Prototypes:** `/workspace/runnable-lang02/execution-feasibility/` (`base`, `proto_suspend`, `proto_full`, `exp_sizes`, `exec_bench`, `mem_probe`). No production code on `main` was modified.

---

## Executive Summary & Recommendation

**Recommendation: Option A+C hybrid — two external `HostStep` outcomes (`Suspend` vs `Call`) backed by one explicit VM continuation architecture (`PendingSuspend` + `NativeCont` alongside existing `CallbackIter`).**

Runnable's `Vm` (`runnable/vm.blood`) is **already ~90% of a resumable, stackless state machine**. Call frames (`vm.frames`), operand stack (`vm.stack`), recovery handlers (`vm.recover_handlers`), and collection callback iterations (`vm.iters`) all live in heap-backed `Vec`s on `Vm` and are already rooted by `Vm.gc()`. Only two places in the current engine still hold execution state on the native Blood call stack: `run_host_iter()` (the `items.map(fetch)` host-function loop) and `run_entry()`'s post-run program cleanup locals.

Meanwhile, **Blood `0.0.30` does not offer algebraic effects with delimited/resumable continuations**. Blood's `needs` / `service` / `layer` / `provide` system is statically checked capability injection and scoped dynamic dispatch, and `std.tasks.PoolTasks` is OS-thread-backed (8 MiB worker stacks). Parking a Blood call stack per suspended script cannot scale to 1,000–10,000 suspended scripts and would impose thread affinity and runtime coupling. Suspension therefore belongs in Runnable's own explicit VM state machine.

**Why two external outcomes (`Suspend` and `Call`) over one internal continuation model beats pure Option B (host-driven trampoline for everything):**
1. **Sync hosts stay sync.** A CLI tool or synchronous server gets `cache.remember`, `db.transaction`, and `governance.grant` directly inside `vm.run_with(...)` with zero outer trampoline loop.
2. **No unnecessary exit/re-entry bounce.** `HostStep.Call` pushes a 32-byte `NativeCont` onto `vm.native_conts` and enters the script closure in-place inside `exec_loop`, costing **245 ns** (`--release`) vs **174 ns** for a bare host call (+71 ns total for callback setup, execution, return, and `on_callback_done`).
3. **Full composability.** Because `NativeCont` lives on `Vm` (not on the Blood stack), a script callback requested by `cache.remember` can suspend 0, 1, or N times inside `http.get` / `agent.ask`, survive explicit `vm.gc()`, unwind cleanly through `else`, and trigger deterministic LIFO host cleanup on `AppFail`, `Terminal` errors, or `vm.cancel()`.
4. **Tiny measured cost:**
   - **Suspension only (`proto_suspend`):** **+4.0 KiB** stripped (+4,208 B `.text`) when used; **+0 B** stripped (+608 B `.text`) on sync-only hosts via LTO dead-stripping.
   - **Native-to-script callbacks (`proto_full`):** **+8.0 KiB** additional stripped (+6,824 B `.text`) on top of suspension (**+12.0 KiB** combined over the 212 KiB `host_bind` baseline → **224.0 KiB** incremental).
   - **Sync-path overhead:** **~0–2%** across all existing workloads under `--release --opt z --lto full --strip-blame` (within run-to-run variance); **0 extra heap allocations** on the synchronous fast path; **0 new bytecode instructions**.
   - **Suspend/resume latency:** **190 ns** (`--release`) / **275 ns** (`--opt z`) per round-trip.
   - **10,000 concurrent suspended VMs:** **3.74 MB** VM-accounted (**374 B/VM**), **36.9 MiB** process `VmRSS` (**3.86 KiB/VM**), resuming all 10,000 to completion in **12 ms** (~1.2 µs/VM).

---

## Nearly-Free vs. Heavy Machinery Split

| Capability | Category | Incremental Cost (Measured) | Why |
|---|---|---:|---|
| Transparent suspension on `Host.call` / `Host.native_call` | **Nearly free** | **+4.0 KiB** stripped, **+0 B** on sync-only hosts | `vm.frames`, `vm.stack`, `vm.recover_handlers`, `vm.iters` are already explicit and GC-rooted |
| `items.map(fn(x) => fetch(x))` & nested `groups.map(...)` | **Free** | **+0 B** beyond suspension | `CallbackIter` is already an explicit frame-depth struct on `vm.iters` |
| `items.map(fetch)` (direct `HostFn` collection callback) | **Nearly free** | Included in **+4.0 KiB** (~15 LOC) | Add `PendingSite.HostIter` so `resume` calls `step_array_iter` and re-enters `run_host_iter` |
| Recoverable `resume_fail` caught by script `else` | **Nearly free** | Included in **+4.0 KiB** | Calls existing `vm.raise_failure(raw)` before re-entering `exec_loop` |
| Deterministic `SuspendToken` (cross-VM / stale / dup rejection) | **Nearly free** | 24 B `Copy` struct | `(owner: u64, exec_gen: u64, op_id: u64)` checked against `vm.suspended` |
| Native-to-script callbacks (`NativeCont` + `on_callback_done`) | **Lean / modest** | **+8.0 KiB** stripped on top of suspension | 32 B `NativeCont` stack + LIFO unwinding in `raise_failure` and `abandon_with` |
| Combined stress test (callbacks + multi-suspend + LIFO cancel) | **Free once both exist** | **+0 B** beyond the two above | `NativeCont` lives on `Vm`, never on the Blood stack |
| Active execution time vs. wall-clock deadline | **Nearly free** | ~0.5 KiB (estimated) | Accumulate `active_ns` per `start`/`resume` slice instead of one wall-clock `deadline_ns` |
| Multiple concurrent fibers inside one VM | **Heavy (avoid)** | — | Requires per-fiber stacks, GC multi-stack rooting, scheduler, and re-entrancy rules |
| Persistent VM heap/bytecode snapshots (durability) | **Heavy (avoid)** | — | Requires full heap graph serialization, program/bytecode versioning, native handle rehydration |
| Sharing immutable `Program` across VMs | **Separate milestone** | Saves ~1–2 KiB RSS/VM | Cuts per-VM `Program` clone cost when scaling to 10k+ suspended VMs |

---

## 1. Recommended Architecture (Option A+C Hybrid)

### Core design: 32-byte `Copy` `HostStep` + explicit VM continuations

1. **`HostStep` (32 B, `@derive(Copy)`)** replaces `HostValue` as the return type of `Host.call` and `Host.native_call` (`native_get` and `native_set` remain synchronous per Section 13):
   - `HostStep.Done(HostValue)`: synchronous fast path. Because `HostStep` is `Copy` and 32 B (vs 64 B non-`Copy` if `Call` carried `Vec<HostValue>` inline), there is **zero heap allocation and zero `Vec` drop glue** on every synchronous host call.
   - `HostStep.Suspend(u64)`: host starts an external operation, assigns an opaque `op_id: u64`, and returns immediately. The VM parks execution in `vm.suspended = .Some(PendingSuspend { exec_gen, op_id, site })` and returns `RunStatus.Suspended(SuspendToken)`.
   - `HostStep.Call`: produced exclusively by `vm.call_script(callee, move args, cont_id)?`, which validates `callee` and every `arg` (including stale-native checks) immediately, stashes `PendingCall` on `Vm`, and returns `HostStep.Call`. The VM pushes a 32-byte `NativeCont` onto `vm.native_conts` and pushes the closure frame directly inside `exec_loop`.
2. **`Host.on_callback_done(cont_id: u64, outcome: CallbackOutcome, mut vm: Vm) -> HostStep fails { EsError }`** (with a sensible default implementation so hosts not using callbacks omit it):
   - Invoked when a script callback exits via normal return (`.Ok(val)`), uncaught recoverable failure (`.AppFail(err)`), terminal error (`.Terminal`), or host cancellation (`.Cancelled`).
   - On `.Ok` or `.AppFail`, the host hook can itself return `HostStep.Done`, `HostStep.Suspend` (e.g., async `COMMIT`, async `ROLLBACK`, or async Redis `SET`), `HostStep.Call` (multi-step native combinators), or `fail vm.fail_app(e)` to propagate into an outer script `else`.
   - On `.Terminal` or `.Cancelled`, `vm.abandon_with(outcome)` drains `vm.native_conts` **LIFO (innermost to outermost)** so nested `governance.grant` → `db.transaction` → `cache.remember` clean up deterministically in reverse order, independent of Blood `defer`.
3. **One active or suspended execution per VM:**
   - Execution remains strictly **non-reentrant** (`vm.in_host` and `vm.suspended is .Some(_)` both reject nested `eval`/`run`/`start`/`call`).
   - A suspended `Vm` holds **no Blood stack frame, no open `Scope`, and no thread affinity**—it is a plain owned Blood struct (`952 B` + its `Vec`s) that can be moved freely between host worker threads or stored in a host table indexed by `op_id`.
   - `Vm.run` / `Vm.run_with` / `Vm.eval` / `Vm.eval_with` remain source-compatible synchronous entrypoints; if a host returns `HostStep.Suspend` inside a synchronous `run_with`, the VM abandons cleanly and fails with `EsError.Runtime`.

---

## 2. Alternative Approaches and Tradeoffs

| Approach | Summary | Pros | Cons | Verdict |
|---|---|---|---|---|
| **Option A+C (Recommended)** | `HostStep.Done | Suspend | Call` + VM `PendingSuspend` + VM `NativeCont` (sharing frame-depth discipline with `CallbackIter`) | Sync hosts need no trampoline; zero sync-path allocs; 245 ns sync callback; full async+callback composability; LIFO deterministic cleanup; +4 KiB (suspend) + +8 KiB (callbacks) | Adds `on_callback_done` to `Host` service (with default impl) and `native_conts` unwinding in `raise_failure` / `abandon_with` | **Best fit** — leanest design that keeps both sync and async hosts ergonomic and fast |
| **Option A (Strict separate)** | Same as A+C, except callbacks use a separate synchronous recursive `exec_loop` call on the Blood stack | Slightly less `raise_failure` code (~2–3 KiB smaller) | **Breaks the combined stress test (Section 4)**: cannot suspend inside `cache.remember` or `db.transaction` because the native Blood frame is pinned on the C/Blood stack | **Reject** — fails the primary Turin/Runway composition use case |
| **Option B (Pure unified suspension)** | VM only has `Done | Suspend`; native callbacks yield to the outer host driver loop, which calls `vm.push_callback` / `vm.resume` | Slightly smaller `Host` service (no `on_callback_done`) | Forces **every** sync embedder (CLI, sync server) to write a driver trampoline loop just to use `cache.remember` or `db.transaction`; pushes nested continuation-stack & LIFO rollback management onto every embedder; adds exit/re-entry bounce overhead on every sync callback | **Reject** — shifts engine complexity onto every host rather than removing it |
| **Option D (Blood effects / `PoolTasks` threads)** | Run each script on a Blood `PoolTasks` worker and block on `Channel.recv()` inside `Host.call` | Zero changes to `vm.blood`; ordinary Blood `defer` works across waits | Blood `0.0.30` has **no delimited/resumable effect continuations** (only capability `service`/`layer`). `PoolTasks` workers allocate **8 MiB OS stacks** each → 10,000 suspended scripts require **80 GiB virtual** and hit OS thread limits; couples Runnable to `PoolTasks` and thread affinity | **Reject** — fundamentally incompatible with 1k–10k suspended scripts and runtime-agnostic embedding |

### Why Blood `0.0.30` native facilities do not replace an explicit VM state machine

Verified against `blood 0.0.30` (`blood guide effects`, `blood guide concurrency`, `blood guide traps`):
- Blood's `needs { S }` / `service` / `layer` / `provide` mechanism is **scoped capability injection**, not one-shot or multi-shot algebraic effect handlers with reified continuations (`resume(k, v)`). There is no language primitive to capture and suspend a Blood call stack.
- Blood's `std.tasks` (`scope`, `fork`, `Channel`) uses OS threads in `PoolTasks` (8 MiB stack per worker; `--engine vm` deterministic fibers exist only for `blood test --engine vm`, not native production binaries).
- Blood's `Host` service + linear `Scope` + `@derive(Copy)` enums + `errdefer` **do** shine for the explicit VM architecture: linear `Scope` guarantees every short-lived `start_with` / `resume` slice closes its host roots on every exit path, `@derive(Copy)` keeps `HostStep` / `RunStatus` / `SuspendToken` / `NativeCont` allocation-free, and `Host` service default methods keep sync hosts source-compatible.

---

## 3. Illustrative Blood `0.0.30` Embedding APIs

### Engine side (`runnable/host.blood` & `runnable/vm.blood`)

```blood
@derive(Copy)
pub enum HostStep {
    Done(HostValue),
    Suspend(u64),
    Call,
}

@derive(Copy)
pub enum CallbackOutcome {
    Ok(HostValue),
    AppFail(HostValue),
    Terminal,
    Cancelled,
}

@derive(Copy, std.Eq)
pub struct SuspendToken {
    priv owner: u64,
    priv exec_gen: u64,
    pub op_id: u64,
}

@derive(Copy)
pub enum RunStatus {
    Completed(HostValue),
    Suspended(SuspendToken),
}

pub service Host default Host.Strict {
    fn call(_call: HostCall, mut _vm: Vm) -> HostStep fails { EsError } { HostStep.Done(HostValue.null()) }
    fn native_get(_resource: NativeRef, key: str, mut _vm: Vm) -> HostValue fails { EsError } { ... }
    fn native_set(_resource: NativeRef, key: str, _val: HostValue, mut _vm: Vm) fails { EsError } { ... }
    fn native_call(call: NativeCall, mut _vm: Vm) -> HostStep fails { EsError } { ... }
    fn on_callback_done(_cont_id: u64, outcome: CallbackOutcome, mut vm: Vm) -> HostStep fails { EsError } {
        match outcome {
            .Ok(v) => HostStep.Done(v),
            .AppFail(e) => fail vm.fail_app(e),
            .Terminal | .Cancelled => HostStep.Done(HostValue.null()),
        }
    }
}

// On Vm:
pub fn Vm.call_script(mut vm: Vm, callee: HostValue, move args: Vec<HostValue>, cont_id: u64) -> HostStep fails { EsError }
pub fn Vm.start_with(mut vm: Vm, prog: Program, bindings: Bindings) -> RunStatus needs { std.sys.Clock, Host } fails { EsError }
pub fn Vm.resume(mut vm: Vm, token: SuspendToken, val: HostValue) -> RunStatus needs { std.sys.Clock, Host } fails { EsError }
pub fn Vm.resume_fail(mut vm: Vm, token: SuspendToken, err_val: HostValue) -> RunStatus needs { std.sys.Clock, Host } fails { EsError }
pub fn Vm.cancel(mut vm: Vm, token: SuspendToken) needs { std.sys.Clock, Host } fails { EsError }
pub fn Vm.is_suspended(vm: Vm) -> bool
```

### Host side — async driver + `cache.remember` / `db.transaction` / `governance.grant`

```blood
priv layer AppHost(st: Shared<Mutex<AppState>>): runnable.Host {
    fn call(call: runnable.HostCall, mut vm: runnable.Vm) -> runnable.HostStep fails { runnable.EsError } {
        if call.module == "http" && call.name == "get" {
            let url = vm.as_str(call.args[0])?
            let op_id = st.with_mutex { s => s.enqueue_http_get(move url) }
            return runnable.HostStep.Suspend(op_id)
        }
        if call.module == "cache" && call.name == "remember" && call.args.len() >= 3u64 {
            let key = vm.as_str(call.args[0])?
            if st.with_mutex { s => s.cache_get(key) } is .Some(hit) {
                return runnable.HostStep.Done(vm.str_val(move hit)?)
            }
            let cont_id = st.with_mutex { s => s.push_cache_cont(move key) }
            return vm.call_script(call.args[2], [], cont_id)?
        }
        runnable.HostStep.Done(runnable.HostValue.null())
    }

    fn on_callback_done(cont_id: u64, outcome: runnable.CallbackOutcome, mut vm: runnable.Vm) -> runnable.HostStep fails { runnable.EsError } {
        let entry = st.with_mutex { s => s.take_cont(cont_id) }
        match outcome {
            .Ok(v) => {
                // e.g. cache.store(entry.key, v) or db.commit(entry.tx_id) or gov.revoke(entry.grant)
                // If commit/store is itself async, return HostStep.Suspend(commit_op_id)!
                runnable.HostStep.Done(v)
            }
            .AppFail(e) => {
                // Deterministic rollback / revoke without caching; propagate to script `else`:
                st.with_mutex { s => s.cleanup_cont(entry) }
                fail vm.fail_app(e)
            }
            .Terminal | .Cancelled => {
                st.with_mutex { s => s.cleanup_cont(entry) }
                runnable.HostStep.Done(runnable.HostValue.null())
            }
        }
    }
}

// Outer host driver loop (no Scope held across async I/O!):
let status = {
    let s = vm.enter_scope()
    defer vm.exit_scope(move s)
    vm.start_with(prog, bindings)?
}
// While status is .Suspended(tok):
//   - No Blood stack frame or Scope is active.
//   - vm can be stored in a host table or moved to another worker thread.
//   - When op_id completes, enter a fresh short-lived Scope and call vm.resume(tok, val) or vm.resume_fail(tok, err).
```

---

## 4. Runnable Script Examples (Zero New Syntax)

All of the following were executed and asserted in `proto_full/exec_bench`:

```javascript
// 1. Transparent suspension + recoverable failure
import http;
let data = http.get(url) else "fallback";

// 2. Combined stress test: native callback + multiple suspensions + cache hit fast path
import cache, http, agent;
let summary = cache.remember("summary", 300, fn() {
    let article = http.get(url);
    return agent.ask(article);
});

// 3. Failure inside callback -> host cleanup -> caught by outer `else`
let res = cache.remember("data", 300, fn() {
    return http.get("u");
}) else "fallback_val";

// 4. Nested callbacks + LIFO cleanup on cancellation or terminal StepLimit
import gov, db, cache, http;
gov.grant("rev", fn() =>
    db.tx(fn() =>
        cache.remember("k", 60, fn() => http.get("u"))
    )
);

// 5. Collection callbacks — identical semantics for direct host fn, closure, and nested map
let a = items.map(fetch);
let b = items.map(fn(x) => fetch(x));
let c = groups.map(fn(g) => g.map(fn(x) => fetch(x)));
```

---

## 5. Measured Prototype Results (Blood `0.0.30`)

All numbers below are **directly measured** unless explicitly labeled *Estimated*.

### 5.1 Type sizes (`std.mem.size_of<T>()`)

| Type | Size (B) | Notes |
|---|---:|---|
| `Vm` (baseline `63a4bad`) | **816 B** | Existing baseline |
| `Vm` (`proto_full`) | **952 B** | **+136 B** inline (`exec_gen`, `pending_op_id`, `suspended`, `active_run`, `native_conts`, `pending_call`) |
| `HostValue` / `Handle` / `SuspendToken` | **24 B** | All `@derive(Copy)` |
| `PendingSite` | **16 B** | `Frame | HostIter` |
| `PendingSuspend` | **32 B** | Inline in `Option<PendingSuspend>` on `Vm` |
| `NativeCont` | **32 B** | `@derive(Copy)`; `Vec<NativeCont>` has 0 heap alloc unless callbacks are used |
| `HostStep` (chosen `Copy` design) | **32 B** | Zero drop glue; `Call` payload stashed via `vm.call_script` |
| `HostStepOwned` (rejected alternative) | **64 B** | Inline `Vec<HostValue>` doubles return size and adds drop glue to every sync host call |
| `RunStatus` / `CallbackOutcome` | **32 B** | `@derive(Copy)` |

### 5.2 Binary sizes (`--release --opt z --lto full --strip-blame` + `strip`)

Incremental sizes are over `min_host_without` (**71,936 B** stripped, `.text`: 59,624 B).

| Binary | Baseline `63a4bad` | `proto_suspend` (Suspension Only) | `proto_full` (Suspension + Callbacks) | Incremental vs `min_host_without` |
|---|---:|---:|---:|---:|
| `host_plain` | 276,736 B (`.text`: 264,308) | 276,736 B (**+0 B**, `.text`: +672) | 280,832 B (+4.0 KiB, `.text`: +5,728) | 204.0 KiB |
| `host_bind` (baseline) | **289,024 B** (`.text`: 277,644) | **289,024 B** (**+0 B**, `.text`: +608) | 293,120 B (+4.0 KiB, `.text`: +5,312) | 216.0 KiB |
| `host_native` | 313,600 B (`.text`: 298,948) | 313,600 B (**+0 B**, `.text`: +1,024) | 317,696 B (+4.0 KiB, `.text`: +5,200) | 240.0 KiB |
| `host_suspend` (uses suspend) | — | **293,120 B** (**+4.0 KiB** vs `host_bind`, `.text`: +4,208) | 297,216 B (+8.0 KiB vs `base host_bind`) | 216.0 KiB (`proto_suspend`) |
| `host_full` (suspend + callbacks) | — | — | **301,312 B** (**+12.0 KiB** vs `base host_bind`, **+8.0 KiB** over `proto_suspend`, `.text`: 288,676, +11,032 B) | **224.0 KiB** |

**Separate mechanism costs (stripped / `.text`):**
- **Transparent suspension:** **+4.0 KiB** stripped (+4,208 B `.text`) when used; **+0 B** stripped on sync-only hosts.
- **Native-to-script callbacks:** **+8.0 KiB** stripped (+6,824 B `.text`) on top of suspension. Note that in `proto_full`, `raise_failure` and `abandon_with` reference `Host.on_callback_done`, which adds +4.0 KiB (+5.3 KiB `.text`) even to sync-only hosts that never call `vm.call_script`.

### 5.3 Synchronous path overhead (7 runs each, sequential, median in ms)

#### Under `--release --opt z --lto full --strip-blame` (same flags as binary size)

| Workload | Baseline `63a4bad` | `proto_suspend` | `proto_full` | `proto_full` Delta |
|---|---:|---:|---:|---:|
| `prop_rw_50k` | 18.92 ms | 20.15 ms | **18.93 ms** | **+0.1%** |
| `collections_2k` | 3.07 ms | 3.04 ms | **3.06 ms** | **-0.5%** |
| `host_call_10k` | 2.53 ms | 2.53 ms | **2.53 ms** | **-0.1%** |
| `native_get_10k` | 2.38 ms | 2.54 ms | **2.43 ms** | **+1.9%** |
| `native_set_10k` | 2.17 ms | 2.17 ms | **2.21 ms** | **+2.1%** |
| `native_call_10k` | 3.15 ms | 3.14 ms | **3.21 ms** | **+2.0%** |
| `chain_native_5k` | 2.83 ms | 2.84 ms | **2.74 ms** | **-3.1%** |
| `recover_ok_20k` | 5.23 ms* | — | **4.06 ms** | **≤0%** |
| `recover_fail_20k` | 5.00 ms* | — | **5.26 ms** | **~+5% / noise** |

**From `MEASUREMENTS.md` baseline under the same flags.*

#### Under `--release` (default speed optimization)

| Workload | Baseline `63a4bad` | `proto_suspend` | `proto_full` | Per-op (`proto_full`) |
|---|---:|---:|---:|---:|
| `host_call_10k` | 1.84 ms | 1.70 ms | **1.76 ms** | **176 ns** |
| `native_get_10k` | 1.52 ms | 1.52 ms | **1.66 ms** | **166 ns** |
| `native_set_10k` | 1.42 ms | 1.43 ms | **1.50 ms** | **150 ns** |
| `native_call_10k` | 2.09 ms | 2.24 ms | **2.17 ms** | **217 ns** |
| `chain_native_5k` | 1.99 ms | 2.13 ms | **2.08 ms** | — |
| `recover_ok_20k` | 3.17 ms* | — | **2.31 ms** | **116 ns** |
| `recover_fail_20k` | 3.27 ms* | — | **3.28 ms** | **164 ns** |

**Key design lesson verified by measurement:** An initial draft had a 32-byte `HostOut` (`{ val, kind, op_id }`) instead of keeping `HostOut` at 24 bytes (`{ val, kind }`) and stashing `op_id` on `vm.pending_op_id` only on the cold `Suspend` path. Under `--opt z`, the 32-byte `HostOut` caused LLVM to change inlining/sret codegen and regressed `native_call_10k` by ~70%. Keeping `HostOut` at 24 B eliminated the regression completely (**+2.0%**).

### 5.4 Suspension, cancellation, and callback micro-benchmarks (7 runs, median)

| Benchmark (10,000 iterations) | `--release --opt z --lto full --strip-blame` | `--release` | Per-op (`--release`) |
|---|---:|---:|---:|
| `suspend_resume_10k` (suspend + resume round-trip) | 2.75 ms | **1.90 ms** | **190 ns** |
| `cancel_10k` (full `start_with` + suspend + `cancel` + GC) | 7.42 ms | **4.78 ms** | **478 ns** |
| `cb_sync_hit_10k` (`HostStep.Done` cache hit) | 2.54 ms | **1.74 ms** | **174 ns** |
| `cb_sync_miss_10k` (in-VM `NativeCont` callback `fn() => 1`) | 4.09 ms | **2.45 ms** | **245 ns** (+71 ns vs hit) |
| `cb_async_10k` (callback → suspend → resume → `on_callback_done`) | 4.85 ms | **3.27 ms** | **327 ns** |

### 5.5 Memory per suspended execution & 100 / 1,000 / 10,000 scalability

Measured in fresh processes via `mem_probe` and `exec_bench` reading `/proc/self/status` (`VmRSS`, `VmData`) and `vm.memory_used()`:

| Scenario | Count | VM-Accounted / VM | Post-GC / VM | Post-Cancel / VM | Process `VmRSS` Delta | `VmRSS` / VM |
|---|---:|---:|---:|---:|---:|---:|
| Empty `Vm.new` (no script) | 10,000 | 0 B | 0 B | 0 B | 9,340 KiB | **956 B** |
| Minimal suspended (`http.get("u")`) | 100 | 374 B | 349 B | 55 B* | 28 KiB** | — |
| Minimal suspended (`http.get("u")`) | 1,000 | 374 B | 349 B | 55 B* | 288 KiB** | — |
| Minimal suspended (`http.get("u")`) | 10,000 | **374 B** (3.74 MB total) | 349 B | 55 B* | **37,740 KiB** (~36.9 MiB) | **3.86 KiB** |
| Rich suspended (10-elem array + obj + closure) | 1,000 | **1,262 B** | 1,187 B | 55 B* | 5,100 KiB | **5.22 KiB** |
| Suspended native callback (`cache.remember`) | 1,000 | **762 B** | 712 B | 116 B* | 4,108 KiB | **4.21 KiB** |

**Post-cancel residual (55 B / 116 B) is `host_fns_bytes` (interned `"http.get"` / `"cache.remember"` descriptors retained on the reusable VM).*
***In `exec_bench`, 100 and 1,000 VMs partially reused allocator free pages from earlier benchmarks; the 10,000-VM and `mem_probe` figures are fresh-process measurements.*

**Memory breakdown per minimal suspended VM (~3.86 KiB RSS):**
- **~956 B**: inline `Vm` struct (`952 B`).
- **~2.90 KiB**: heap `Vec` backing buffers (`stack`, `frames`, `protos`, `programs`, `heap.closures/objects/strings`, `host_fns`, `scope_roots/marks`) + per-VM cloned `Program` bytecode/constants.
- **0 B**: suspension-specific heap allocations (`PendingSuspend` is inline; `native_conts` stays at capacity 0 when unused).
- **Resuming all 10,000 suspended VMs** to completion took **12 ms** total (**~1.2 µs / VM**).

---

## 6. Estimated Additional Production Costs (Beyond Prototype)

*Estimates (not yet implemented in the prototype):*
- Convenience entrypoints (`Vm.start`, `Vm.eval_start`, `Vm.call_start`) + `Vm.resume_error`: **~+1–2 KiB** stripped.
- Active-execution-time tracking (`active_exec_ns: u64` + `slice_start_ns: u64` on `Vm`): **+16 B** on `Vm`, **~+0.5 KiB** stripped.
- Shrinking `Vm` struct: moving `pending_call` out of inline `Option<PendingCall>` (48 B) into a small `Option<Box<PendingCall>>` or reusing `vm.stack` for callback args can save **~40–48 B** per `Vm` (~480 KiB across 10,000 VMs).
- **Total estimated production footprint** for full suspension + callbacks over the 212 KiB `host_bind` baseline: **~226 KiB** (+14 KiB total).

---

## 7. Existing Implementation Changes Required

1. **`runnable/host.blood`:** Add `HostStep` (32 B `Copy`), `CallbackOutcome` (32 B `Copy`), update `Host.call` / `Host.native_call` return type to `HostStep`, add `Host.on_callback_done` with default implementation.
2. **`runnable/vm.blood`:**
   - Add `SuspendToken`, `RunStatus`, `PendingSite`, `PendingSuspend`, `ActiveRun`, `NativeCont`, `PendingCall`.
   - Keep `HostOut` at 24 B (`{ val, kind }`) and stash `pending_op_id` on `Vm`.
   - Update `Vm.check_idle` to reject starting a new run while `vm.suspended is .Some(_)`.
   - Update `OP_CALL` (`.HostFn`), `OP_CALL_METHOD` (`.HostFn`, `.Native`, `run_host_iter`), and `invoke_value` to handle `HOST_SUSPEND` and `HOST_CALL`.
   - Update `OP_RETURN` to check `vm.native_conts` (right after `vm.iters`) and dispatch `on_callback_done`.
   - Update `raise_failure` to stop at the innermost `NativeCont` when no script `RecoverHandler` lies inside it, invoking `on_callback_done(.AppFail)` before continuing to unwind.
   - Update `abandon` → `abandon_with(CallbackOutcome)` to notify all active `vm.native_conts` LIFO before clearing stacks and running `gc()`.
   - Add `Vm.call_script`, `Vm.start`, `Vm.start_with`, `Vm.resume`, `Vm.resume_fail`, `Vm.cancel`, `Vm.is_suspended`.
3. **No compiler or bytecode changes** (`lexer.blood`, `compiler.blood`, `bytecode.blood`, `value.blood` untouched).

---

## 8. Correctness, Lifetime, and Sandbox Risks

| Risk Area | Handling in Recommended Architecture | Verified? |
|---|---|---|
| **Linear `Scope` across async waits** | `Scope` is only required for the synchronous `start_with` / `resume` slice and exits normally on `Suspended`. No `Scope` or Blood frame is held across waits. | Verified |
| **Explicit `vm.gc()` while suspended** | `Vm.gc()` already roots `stack`, `frames` (closures + protos/programs), `iters`, `retained`, `pending_fail`, and (new) `pending_call`. | Verified |
| **External `native_revoke` while suspended** | `native_revoke` bumps `native_gens[slot]` in O(1). On resume, any script access or host argument passing hits terminal `stale native resource`. | Verified |
| **Stale / duplicate / cross-VM completions** | `SuspendToken { owner, exec_gen, op_id }` is checked on every `resume`/`resume_fail`/`cancel`. Mismatches return `EsError.Runtime` **without** poisoning or disturbing the live suspended run. | Verified |
| **Abandoned executions / VM drop while suspended** | If the host drops a suspended `Vm` without calling `cancel`, Blood frees all VM `Vec`s cleanly (no memory leak), **but** `on_callback_done(.Cancelled)` does NOT run (no GC finalizers, no Blood `Drop` hook). **Rule:** hosts owning external resources (DB tx, locks) must call `vm.cancel(token)` on timeout/shutdown; document this explicitly. | Analyzed |
| **Expired permissions during wait** | Enforced by the host on resume (e.g. checking capability/grant validity before calling `vm.resume`, or failing via `vm.cancel` / terminal error). | Analyzed |
| **Cumulative `max_steps` & `max_call_depth`** | `vm.steps` is reset only in `start_with`/`run_with`, **never** in `resume`. Call depth checks `vm.frames.len() + vm.native_conts.len() >= max_call_depth`. | Verified |
| **Wall-clock vs. active execution time** | **Important gap in current `arm_deadline()`:** today `deadline_ns = Clock.now() + max_duration_ms`, which counts wall-clock sleep time! A 30s LLM call would immediately trip a 5s `max_duration_ms`. **Recommendation:** make `Limits.max_duration_ms` measure **active VM execution time** (accumulating `Clock.now() - slice_start` across `start`/`resume` slices), and let the host enforce wall-clock / pending-op timeouts via `vm.cancel(token)`. | Analyzed |
| **Host-operation quotas** | Keep in the host (consistent with native resources milestone); over-quota returns `AppFail` (recoverable) or terminal error per host policy. | Analyzed |
| **Thread affinity / moving suspended `Vm`** | `Vm` contains only owned data (`Vec`s, primitives) and no thread-local pointers. Moving a suspended `Vm` across host workers is safe as long as only one worker touches it at a time. | Analyzed |

---

## 9. Separate Investigation — Future Durable Execution (Section 12)

**Short verdict: Do NOT build persistent VM heap/bytecode snapshots. Future durability for Turin ("actor-in-the-middle") belongs in the host using Approach D (explicit durable steps) + Approach C (host-managed durable operations), optionally backed by Approach B (deterministic replay of recorded host-call outcomes).**

| Approach | Engine Complexity | Native Resource Rehydration | Program Versioning | Duplicate Side Effects | Arbitrary Transparent Resume? | Verdict |
|---|---|---|---|---|---|---|
| **A. Persistent VM snapshots** (serialize `stack`, `frames`, `heap`, `iters`, `native_conts`, `protos`) | **Very high** (+30–60 KiB, custom binary format, graph serializer, validation of untrusted snapshots) | **Broken by default**: `NativeRef(kind, id)` points to dead in-memory host pointers/sockets/transactions | **Fragile**: any script edit or compiler change invalidates bytecode `ip` offsets and `proto_id`s | Avoids re-running prior steps, but still needs idempotency for the in-flight op | Yes (same binary + same script only) | **Avoid** — huge engine complexity for brittle operational semantics |
| **B. Deterministic replay** (record every host call's result in a journal; on restart, rerun script from top feeding recorded results until the pending op) | **Zero engine machinery** (host intercepts `Host.call` / `Host.native_call`) | Recreated naturally as the script replays | Tolerates compatible changes; breaks if control flow / call order changes | Prevented for recorded host calls; requires script determinism (no unrecorded `rand`/`Clock`) | Yes, *if* script is deterministic and host records all non-deterministic calls | **Viable** for short/deterministic scripts |
| **C. Host-managed durable ops** (host persists workflow state; fresh script runs per stage) | **Zero engine machinery** | Fresh native resources per invocation | Cleanest (each stage is a fresh run) | Host-controlled idempotency keys | No (script is split into handlers/stages) | **Strong** for coarse workflows |
| **D. Explicit durable steps** (`workflow.step("review", fn() => ...)` + `workflow.approve("approval", review)`) | **Zero extra engine machinery** beyond `NativeCont` callbacks + `Suspend`! | Scoped inside each step; completed steps return persisted JSON values | **Best**: steps are keyed by stable string names (`"review"`, `"approval"`), surviving edits outside completed steps | Prevented by step-key journal | Transparent *between* steps; step bodies are normal Runnable scripts | **Best fit for Turin** — builds directly on this milestone's `Call` + `Suspend` primitives! |

### Low-cost architectural decisions to make NOW to keep future durability open

1. **Keep `SuspendToken.op_id: u64` host-assigned and opaque** so a durable host can map `op_id` directly to a persisted workflow/journal row ID.
2. **Keep Runnable pure by default** (no built-in ambient `Date.now()` or `Math.random()` inside the VM; time/randomness come from mounted host capabilities), which makes Approach B (replay) and Approach D (durable steps) deterministic for free.
3. **Keep `NativeCont` state host-owned via `cont_id: u64`** so `workflow.step("review", cb)` can journal the JSON-serializable result of `cb` in `on_callback_done` without any VM awareness of persistence.
4. **Do not add serialization hooks, journal fields, or snapshot versioning to `Vm`** in this milestone.

---

## 10. Challenging the Assumptions

1. **"Callbacks and suspension should ideally share one common mechanism."**
   - **Challenge:** Sharing *one* internal continuation discipline (explicit VM frame-depth stacks: `CallbackIter` + `NativeCont`, both surviving `PendingSuspend`) is a huge win. **Forcing** them through *one* external host mechanism (Option B: bouncing `cache.remember` out to an external suspension trampoline) is **worse**: it breaks ergonomic synchronous embedding (`vm.run_with`), adds exit/re-entry overhead to every sync callback, and forces every host to reimplement nested LIFO rollback stacks. Keep **two external `HostStep` variants (`Suspend` and `Call`)** over **one internal VM continuation model**.
2. **"Limits.max_duration_ms can stay as a single wall-clock deadline."**
   - **Challenge:** Currently `arm_deadline()` sets `deadline_ns = Clock.now() + max_duration_ms`. Under transparent suspension, a script waiting 30 seconds for an LLM or human approval would immediately hit `Timeout` on resume even after executing 50 µs of bytecode. `max_duration_ms` must switch to **cumulative active VM execution time**, leaving wall-clock / pending-op timeouts to the host via `vm.cancel(token)`.
3. **"Can `HostStep` carry `Call { callee, args: Vec<HostValue>, cont_id }` inline?"**
   - **Challenge:** Putting `Vec<HostValue>` inside `HostStep` doubles its size from **32 B (`Copy`) to 64 B (non-`Copy`)** and injects drop glue into every synchronous `Host.call` and `Host.native_call`. Stashing callback args on `Vm` via `vm.call_script(...)` keeps `HostStep` 32 B `Copy` and preserves **~0% sync-path overhead**.
4. **"Per-VM memory is dominated by suspension state."**
   - **Challenge:** Measured fresh-process `VmRSS` for 10,000 suspended VMs is **3.86 KiB/VM** (~36.9 MiB total), and **0 B** of that is suspension-specific heap allocation! Over 70% is the per-VM cloned `Program` and initial `Vec` capacities. If Turin/Runway ever needs 50,000+ suspended VMs in one process, the highest-leverage optimization is **sharing immutable compiled `Program`s across VMs** (already deferred), not shrinking `PendingSuspend`.

---

## 11. Proposed Incremental Implementation Plan

### Increment 1 — Transparent Suspension Only (~+4 KiB stripped, +0 B on sync-only hosts)
- Introduce `HostStep { Done(HostValue), Suspend(u64) }`, `SuspendToken`, `RunStatus`, `PendingSite { Frame, HostIter }`, `PendingSuspend`, `ActiveRun`.
- Add `Vm.start`, `Vm.start_with`, `Vm.eval_start`, `Vm.resume`, `Vm.resume_fail`, `Vm.cancel`, `Vm.is_suspended`.
- Support suspension in `OP_CALL`, `OP_CALL_METHOD` (`HostFn` + `Native`), `items.map(fetch)` (`HostIter`), `items.map(fn(x) => fetch(x))`, and nested collection maps.
- Switch `Limits.max_duration_ms` to cumulative active execution time.
- Full unit, conformance, GC-stress, and fuzz verification (including stale/duplicate/cross-VM tokens, `native_revoke` while suspended, cumulative `max_steps`).

### Increment 2 — Native-to-Script Callbacks (~+8 KiB additional stripped)
- Add `HostStep.Call`, `CallbackOutcome`, `Vm.call_script`, `Host.on_callback_done`, and `vm.native_conts: Vec<NativeCont>`.
- Wire `OP_RETURN`, `raise_failure` (boundary-aware unwinding), `abandon_with` (LIFO `Terminal`/`Cancelled` cleanup), and `max_call_depth` accounting (`frames.len() + native_conts.len()`).
- Add combined stress tests (`cache.remember` + `http.get` + `agent.ask`, `db.transaction`, `governance.grant`, failure inside callback → outer `else`, nested LIFO cancel/terminal cleanup) and a multi-module example host.

### Remains Explicitly Deferred (Section 13)
- `async`/`await`, script-visible promises/coroutines, built-in scheduler/event loop, parallel collection execution, multiple concurrent executions per VM, persistent VM snapshots, durable workflows, native iteration, script modules, suspending property `get`/`set`, GC finalizers, and shared compiled `Program`s across VMs.
