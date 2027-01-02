# Runnable Verification, Coverage & Confidence — Feasibility Report

**Date:** 2027-01-02  
**Baseline:** `main` at `37883aa` (Native resources + Increment 1 transparent suspension + Increment 2 native callbacks merged)  
**Toolchain:** Blood `0.0.30` (`#b47e811c`), Rust `1.101.0`, `llvm-profdata-19` / `llvm-cov-19`, `mlua 0.12.3` (`luau0-src 0.24.1+luau748`)  
**Engine changes during assessment:** **None** (`runnable/` is byte-for-byte identical to `main`). All prototypes and measurement harnesses live under `verification/` on branch `verification-feasibility` (and `/workspace/runnable-lang02/verification/` for external Rust/scratch probes).

---

## Executive Summary

Runnable (`runnable/`, 6,856 LOC excluding tests) already has a strong foundation of hand-written unit tests (43 workspace tests), a 34-case conformance suite, and a fast grammar/mutation fuzzer (20,000 cases in ~1 s). However, as Runnable moves toward **Turin harnesses, Runway request handlers, and CMS plugins** — including eventually third-party scripts — confidence depends on closing four specific gaps:

1. **Cross-feature lifecycle interactions are tested only by hand-picked scenarios.** Individual mechanisms (scopes, handles, native revocation, suspension tokens, native callbacks) have solid unit tests, but *combinations* of them are not systematically explored. Even a 180-line randomized lifecycle prototype built during this assessment immediately surfaced **two real edge-case bugs/discrepancies** (plus a CLI bug in `fuzz/main.blood`).
2. **Differential properties are largely untested.** Neither the fuzzer nor the unit suite asserts output equivalence across `normal` vs `gc_stress`, `eval_with` vs `run_with`, fresh vs reused VMs, synchronous vs equivalent suspended/resumed runs, or Blood `--dev` vs `--release` vs `--opt z --lto full`.
3. **VM-accounted memory (`max_memory_bytes`) is not process RSS.** Empirical measurements show actual RSS is **1.28× to 7.38×** post-GC accounted bytes depending on workload (and **~930 B** fixed baseline per idle VM), with zero exit leaks confirmed by `blood profile --alloc --heap-live`. Hosts deploying multi-tenant scripts need explicit guidance on the engine-vs-host boundary.
4. **Blood `0.0.30` lacks `@cfg(test)`, `debug_assert`, and `llvm-cov` source coverage — but ships strong alternatives.** Verified empirically: `requires`/`ensures` stay active in `--release`, `dbg()` still evaluates its argument in `--release`, and `__llvm_covmap` is not emitted. However, Blood `0.0.30` *does* ship `blood test --asan` (9.1 s), `blood test --guard` (4.7 s), seeded/taped tests with shrinking, `pkg/verify` (property testing, model checking, `ReachTracker`, mutation checks), `blood profile --alloc --heap-live`, and `--pgo generate` + `llvm-profdata-19` for function/IR-block execution counts.

### Bugs & Discrepancies Found During Assessment (Unfixed, `runnable/` Untouched)

All five items below were verified directly against `main` (`37883aa`); items 1 and 2 have executable reproducer tests in `verification/lifecycle_proto/tests.blood`:

1. **Confirmed Bug — Poisoning a suspended VM strands `native_conts` (`runnable/vm.blood:263–273, 3236`):** When a VM is suspended with active native continuations and gets poisoned by scope misuse (`exit_scope` on wrong VM or out of LIFO order), `vm.poisoned` is set to `true` without clearing `vm.pending` or unwinding `vm.native_conts`. Subsequent `vm.cancel(tok)` fails on `vm.check_poison()?` *before* calling `abandon_with(CallbackOutcome.Cancelled)`, leaving `vm.is_suspended() == true` and stranding host-owned `cont_id` resources without ever calling `Host.on_callback_done`.
2. **Confirmed Behavioral Asymmetry — `resume` / `resume_fail` with a foreign or stale `HostValue` terminates the live suspension (`runnable/vm.blood:3169–3177, 3214–3222`):** Unlike an invalid/stale `SuspendToken` (which fails cleanly and leaves the suspension intact), `vm.unwrap_host(val)?` and `vm.reject_stale_native(raw)?` run *after* `vm.pending = .None`, `vm.exec_gen += 1`, and `errdefer vm.abandon()`. Passing a cross-VM or stale `HostValue` therefore terminates the entire suspended execution (`CallbackOutcome.Terminal`) instead of rejecting the invalid argument pre-mutation.
3. **Confirmed CLI Bug — `fuzz/main.blood` silently ignores `--cases N` (`fuzz/main.blood:799–814`):** `fuzz` parses positional arguments `[CASES [FIRST_SEED [CORPUS_PATH]]]` (plus `--gc-stress`), not `--cases N`. Invoking `blood run --release fuzz -- --cases 5000` causes `arg_num(args, 0, 20000)` to fail parsing `"--cases"` and silently default to `20000` cases starting at seed `5000`.
4. **Unchecked State Transitions — `Vm.set_limits` (`runnable/vm.blood:349–355`):** `set_limits` does not check `vm.poisoned` or `vm.is_suspended()`. Lowering `max_memory_bytes` below live `vm.heap.mem_bytes` leaves `memory_used() > max_memory_bytes` until the next allocation; changing `max_duration_ms` while suspended does not update `vm.remaining_ns`.
5. **Minor Accounting Inconsistency — `retain`, `obj_set`, `arr_push` omit `make_room` (`runnable/vm.blood:417, 721, 753`):** Unlike `str_val`, `obj_new`, `arr_new`, `native_val`, and `root_in_scope`, these three host APIs call `heap.charge(...)` directly without attempting GC via `vm.make_room(...)` first, so they can fail with `MemoryLimit` even when reclaimable garbage is available.

---

## 1. Existing Verification Coverage

### 1.1 Inventory (Measured on `main` at `37883aa`)

| Suite / Artifact | Location | Size | Current Scope | Measured Runtime |
|---|---|---|---|---|
| **Unit tests (core)** | `runnable/tests.blood` | 4,324 LOC, 35 `test` blocks | Language semantics, scopes, handles, GC stress, native resources, suspension, callbacks, probes | **5.41 s** (`--dev`), **13.53 s** (`--release`), **9.13 s** (`--asan`), **4.66 s** (`--guard`) *(all 43 workspace tests)* |
| **Example tests** | `examples/{async_suspend,cache_callbacks,native_minimal,native_resources}` | 8 `test` blocks | End-to-end host patterns, multi-module resources, rollback, async suspension, `cache.remember` | Included in the 43 workspace tests above |
| **Conformance suite** | `conformance/*.rn` + `conformance_runner/main.blood` | 34 scripts + expected outputs (73 LOC runner) | Core Runnable 02 language syntax, strict ops, closures, `else` recovery, loops, JSON, `sort`/`sortBy`, `type()` | **0.04 s** (`--release`) |
| **Fuzzer** | `fuzz/main.blood` + `fuzz/corpus.txt` | 833 LOC | Grammar/mutation generator + `fz_host` sync call, periodic limit checks (step/mem/depth), `to_json`, `retain`/`gc`/`release`, VM reuse | **0.94 s** (20k cases normal), **1.07 s** (20k cases `--gc-stress`) |
| **Benchmarks** | `benches/main.blood` | 268 LOC | Order hook (cold/warm), closures/recursion, native/host microbenches | Manual run |

### 1.2 Guarantee-to-Test Matrix

Legend: **Direct** = dedicated asserting test(s); **Partial** = tested in happy/isolated path only, edge combinations untested; **Assumption** = documented or implied guarantee with no direct test.

| Documented Guarantee | Status | Existing Coverage | Gaps / Unverified Assumptions |
|---|---|---|---|
| **Mandatory active `Scope` for heap ops & execution** | **Direct** | `scope hardening`, `correctness pass`, `host rooting` | — |
| **Scope misuse poisons VM without trapping** | **Partial** | `scope hardening` (wrong VM, out-of-order LIFO) | **Poisoning while suspended with active `native_conts` strands continuations (Bug #1).** `Vm.to_str` & `Vm.set_limits` do not check `poisoned`. |
| **Retained `Handle` lifetime, double-release, cross-VM** | **Direct** | `stale-reference protection`, `hardening`, `fuzz` | `Vm.retain` does not trigger `make_room` GC near memory cap. |
| **`HostValue` VM-id & liveness checks across all host APIs** | **Direct** | `stale-reference protection` | **Passing foreign/stale `HostValue` to `resume`/`resume_fail` abandons live suspension (Finding #2).** |
| **Slot generation retirement at `MAX_LIVE_GEN`** | **Direct** | `generation exhaustion`, `correctness pass` | Tested for a targeted slot; not exercised across all 5 heap pools (strings, arrays, objects, closures, natives) simultaneously. |
| **Native resource `native_revoke` idempotency & handle dominance** | **Direct** | `native resources: lifetime acceptance criteria`, `final review` | Interaction of `native_revoke` *between* `Suspend` and `resume` when resource is in an active iterator or closure capture is only lightly covered. |
| **Suspension tokens: duplicate, stale, cross-VM, reused `op_id`** | **Direct** | `suspension: tokens, invalid transitions, cancel, reuse` | Not fuzzed across randomized multi-VM operation sequences. |
| **Cumulative active `max_duration_ms` & `is_timed_out()`** | **Direct** | `suspension: cumulative active time`, `timeout exhausted before vs during Suspend` | Relies on real wall clock (`std.sys.Clock`) rather than deterministic `Clock.TestControl`, so tight boundary timing can be noisy. `set_limits` mid-suspension untested. |
| **Unexpected sync `Suspend` -> `UnexpectedSuspend { op_id }`** | **Direct** | `suspension: tokens...`, `async_suspend` example | Interaction when `UnexpectedSuspend` happens inside nested `native_conts` (verifying exact-once `Cancelled` unwind) is only partially covered. |
| **Call-depth limit includes `native_conts`** | **Direct** | `callbacks: call-depth accounting` | Boundary interactions with `SITE_HOST_ITER` + `native_conts` + `else` handlers under exact depth `N` / `N+1`. |
| **Exact-once `on_callback_done` & LIFO cleanup** | **Partial** | `callbacks: sync host...`, `nested host-function callbacks` | Broken when VM is poisoned while suspended (Bug #1). Not tested under randomized fault injection (cleanup throwing + suspending + calling `call_script` in arbitrary order). |
| **`cont_id` ownership contract (`call_script` validation before staging)** | **Direct** | `callbacks review: iterative HostFn chaining and failed-registration cleanup` | — |
| **GC rooting of `CallbackOutcome` during `on_callback_done`** | **Direct** | `callbacks review: explicit vm.gc() inside on_callback_done` | — |
| **Memory cap (`max_memory_bytes`), step cap, call-depth cap are terminal** | **Direct** | `hardening`, `lifetimes & edge cases`, `fuzz` `check_limit` | `max_duration_ms` is **not** checked by `fuzz`. Unaccounted stacks/buffers can exceed `max_memory_bytes` in RSS (see §4). |
| **Differential equivalence (normal vs GC stress, eval vs run, fresh vs reused, sync vs async, opt levels)** | **Assumption** | `fuzz` checks compile-fail equivalence only | **No systematic differential oracle exists anywhere in the repo.** |
| **Fuzzing of suspension, callbacks, native resources, scopes** | **Assumption** | None — `fuzz/main.blood` only tests pure scripts + sync `fz_host` | Entire Increment 1, Increment 2, and native-resource surface is untouched by the fuzzer. |

---

## 2. Stateful Lifecycle Testing

### 2.1 Independent Reference Model Design

To verify lifecycle invariants without mirroring the VM's internals, build a small, self-contained **state-machine reference model** in a separate workspace test package (`verification/lifecycle/`, zero edits to `runnable/`).

**Reference State (`RefWorld`):**
- `vms: [RefVm; 2]` (two VMs are sufficient to test all cross-VM ownership and token/handle isolation invariants)
- Per `RefVm`:
  - `poisoned: bool`
  - `scope_depths: Vec<u64>` (tracks valid LIFO scope stack; closing wrong-VM or non-top scope sets `poisoned = true` and clears scopes)
  - `handles: Vec<RefHandle { id, owner, target_kind, target_idx, alive }>`
  - `natives: Vec<RefNative { owner, kind, host_id, alive }>`
  - `suspended: Option<RefSuspend { exec_gen, op_id, active_cont_ids: Vec<u64>, timed_out: bool }>`
  - `stale_tokens: Vec<SuspendToken>`
  - `limits: Limits`
- Shared `HostLog`:
  - `pending_conts: Vec<u64>` (pushed only after `call_script` returns `Ok(HostStep.Call)`)
  - `completed_conts: Vec<(u64, OutcomeTag)>`
  - `double_complete: bool`

**Generated Action Alphabet (16 actions):**
1. `EnterScope(vm)` / `ExitScopeValid(vm)` / `ExitScopeInvalid(vm, wrong_vm_or_outer)`
2. `AllocStr(vm)` / `AllocObj(vm)` / `AllocNative(vm, kind, id)`
3. `RevokeNative(native_idx)` (tests idempotency, handle invalidation, and live-suspension revocation)
4. `Retain(val)` / `GetHandle(h)` / `ReleaseHandle(h)` (including cross-VM and post-revoke)
5. `StartSync(vm, script_kind)` (normal, failing, unexpected-suspend)
6. `StartAsync(vm, script_kind)` (direct suspend, callback-wrapped suspend, nested 2-level callback suspend, `items.map` suspend)
7. `ResumeOk(vm, tok, val)` / `ResumeFail(vm, tok, err)` / `Cancel(vm, tok)` (with valid, stale, duplicate, and cross-VM tokens; valid and foreign/stale values)
8. `ForceGc(vm)` / `ToggleGcStress(vm)` / `SetLimits(vm, limits)`

**Invariants Checked After Every Step:**
- **Exact return-status oracle:** Every action's `Ok`/`Err` matches the reference model's precondition predicate.
- **Suspension integrity:** `vm.is_suspended() == ref_vm.suspended.is_some()`; rejected stale/foreign tokens never alter a live suspension.
- **Exact-once LIFO callback cleanup:** Whenever a run finishes, fails terminally, or cancels, every `cont_id` in `ref_vm.active_cont_ids` appears in `completed_conts` in strict reverse order, `pending_conts.len() == 0`, and `!double_complete`.
- **Handle / native dominance:** `vm.get(h)` succeeds iff `h.alive && target_native.alive && h.owner == vm`; `vm.release(h)` succeeds iff `h.alive && h.owner == vm` (even after `native_revoke`).
- **Memory bound:** `vm.memory_used() <= vm.limits().max_memory_bytes` whenever not lowered below live bytes.

### 2.2 Working Prototype Results (`verification/lifecycle_proto/`)

To prove feasibility on Blood `0.0.30`, we implemented a 10-action prototype in `verification/lifecycle_proto/tests.blood` using Blood's built-in seeded test runner (`test "..." (seed: u64)` with `--seeds 0:50`, alternating normal GC and `set_gc_stress(true)`):

- **Measured result:** **50 seeds × 80 operations = 4,000 randomized lifecycle operations** passed in **1.81 s** (native engine).
- **Finding value immediately demonstrated:** Extending the action alphabet to cover `ExitScopeInvalid` while suspended and `ResumeOk` with a foreign `HostValue` immediately exposed **Bug #1** and **Finding #2** (both preserved as passing reproducer tests in `verification/lifecycle_proto/tests.blood`).
- **Upgrade path with `pkg/verify`:** Adding `verify 0.1.0` to `verification/lifecycle/package.blood` (`test_deps`) unlocks `verify.spec<M, S, A>(model)` (`conform` against `Sut<S, A>`), automatic trace shrinking on failure, `replay:` tokens, and `verify.ReachTracker` to guarantee every state transition (e.g., `Suspend` -> `GC` -> `RevokeNative` -> `ResumeFail` -> `else` recovery) is actually reached rather than vacuously skipped.

---

## 3. Differential Testing

### 3.1 Five High-Value Differential Axes (No External Interpreter Needed)

All five axes below compare Runnable against *itself* under different execution modes and require zero duplication of language semantics:

| Axis | Oracle Property | What Bugs It Catches | Cost |
|---|---|---|---|
| **1. Normal GC vs `set_gc_stress(true)`** | Identical return value (`to_str` + `to_json`) and error class | Missing GC roots, unrooted temporaries, stale-slot reuse during collection, premature program unloading | Very low (~1.1× runtime) |
| **2. Fresh VM vs Reused VM** | Identical result across N sequential runs on a warm VM vs N fresh VMs | State leakage (`pending_fail`, `steps`, `iters`, `native_conts`, program cache collisions, memory leaks) | Very low |
| **3. Direct (`eval`/`eval_with`) vs Compiled (`compile` + `run`/`run_with`)** | Identical compile error or runtime output | Program-caching bugs, `load_program_ref` vs `load_program_owned` divergence, binding-resolution mismatches | Very low |
| **4. Sync (`run_with`) vs Equivalent Resumed (`start_with` + `resume`/`resume_fail`)** | Script with a host function that returns `Done(v)` vs one that returns `Suspend(op)` immediately resumed with `v` (or `fail_app(e)` vs `resume_fail(e)`) produces identical result & side-effect log | Frame/stack/iterator/recovery-handler save-restore bugs, `SITE_FRAME` / `SITE_HOST_ITER` / `drain_native_conts` discrepancies | Low |
| **5. Blood Optimization Matrix (`--dev` vs `--release` vs `--release --opt z --lto full` vs `--asan`/`--guard`)** | Identical conformance + fuzz checksums across all build configs | Blood compiler codegen/LTO bugs, UB/overflow/aliasing differences, stripped-symbol regressions | Medium (CI / toolchain upgrade) |

A working prototype of axes 1–3 is included in `verification/lifecycle_proto/tests.blood` and passes in < 10 ms.

### 3.2 Feasibility of an Independent Reference Interpreter

**Assessment:** Feasible for a pure core subset, **but not recommended as a first-priority deliverable**.

- **Viable subset:** Pure expressions, `let`/shadowing, strict operators (`+`, `==`, `<`), `if/else`, `while`, `for (x in arr)`, `for (k, v in obj)`, `match`, value-capture closures, arrays, objects, `??`/`?.`, `fail`/`else` recovery — excluding host bindings, native resources, suspension, callbacks, and GC.
- **Language & size:** A tree-walking interpreter in **Python (~400–500 LOC)** or **Rust (~600–800 LOC)** is straightforward to write and completely independent of Blood's compiler and bytecode VM.
- **Challenge to the assumption:** A reference interpreter only catches *semantic miscompilations of pure language constructs* (which the 34-case conformance suite + unit tests already cover well), while **completely missing** the highest-risk failure modes for Turin/Runway/CMS: GC rooting, scope/handle/native lifetimes, suspension/resumption, callback LIFO unwinding, and resource limits. Worse, every future language tweak requires maintaining two implementations.
- **Recommendation:** Prioritize the **5-axis self-differential fuzzer** and **stateful lifecycle model** first. Only build a tiny (~400 LOC) pure-core Python reference interpreter later if Runnable opens up to untrusted third-party scripts and you want differential fuzzing of parser/compiler edge cases (e.g., operator precedence, closure capture, `else` recovery).

---

## 4. Resource Accounting

### 4.1 Exact Guarantees of the Four Sandbox Limits

| Limit | Default | Enforcement Mechanism (`runnable/vm.blood`) | Exact Guarantee | Known Gaps / Edge Cases |
|---|---|---|---|---|
| **`max_memory_bytes`** | `1,048,576` (1 MiB) | Charged in `Heap.charge` (strings `24+len`, arrays `32+16*n`, objects `48+...`, closures `32+16*caps`, natives `24`, retained handles `16`, scope roots `16`, programs/host_fns). GC recomputes exact live `mem_bytes`. | Bounds **VM-accounted heap bytes**; terminal `MemoryLimit` error (uncatchable by `else`). | Excludes VM struct (904 B), source text, compiler buffers, `Bindings`, execution stacks (`stack`, `frames`, `recover_handlers`, `iters`, `native_conts`), Vec spare capacity, and host backing buffers. `retain`/`obj_set`/`arr_push` skip `make_room` GC. `set_limits` can lower cap below current usage without immediate error. |
| **`max_steps`** | `1,000,000` | Incremented on bytecode ops, loop edges, collection iterations, and string-comparison budgets. Terminal `StepLimit`. | Bounds VM bytecode work per top-level run; survives suspension/resumption. | Synchronous host calls do not automatically charge steps (host's responsibility). |
| **`max_call_depth`** | `64` | Checked at script calls and inside `vm.call_script` as `frames.len() + native_conts.len() >= max_call_depth`. Terminal `CallDepthLimit`. | Bounds combined script + native continuation depth; prevents stack/frame blowup; survives suspension. | — |
| **`max_duration_ms`** | `0` (disabled) | Checked every 1,024 steps and before/after host & native calls via `std.sys.Clock.now()`. Pauses during `Suspend`; charges active VM + sync native time. Terminal `Timeout`. | Bounds **cumulative active execution time**; exposes `is_timed_out()` if sync host work exhausts budget right before returning `Suspend`. | Does **not** interrupt a hung synchronous host call mid-flight, and does **not** bound suspended wall-clock wait time. `set_limits` mid-suspension does not adjust `remaining_ns`. |

### 4.2 Empirical Measurements: VM-Accounted Memory vs Actual Allocations vs Process RSS

Measured on Linux x86_64 using `verification/mem_audit` (`blood build --release`), reading `/proc/self/status` `VmRSS` deltas across batches of 100–1,000 live VMs, plus `blood profile --release --alloc --heap-live` on a single CMS-objects VM:

| Workload | Batch Size | VM-Accounted Pre-GC / VM | VM-Accounted Post-GC / VM | Process RSS Delta / VM | Ratio (RSS / Post-GC Accounted) |
|---|---:|---:|---:|---:|---:|
| **Idle VM (`Vm.new`)** | 1,000 | 0 B | 0 B | **930 B** *(908 KiB total; `size_of<Vm>() = 904 B`)* | Fixed baseline |
| **Suspended VM (`xs.map(io.fetch)`)** | 1,000 | 569 B | 569 B | **4,202 B** *(4,104 KiB total)* | **7.38×** |
| **Strings (500 interpolated strings)** | 100 | 85,679 B | 33,454 B | **113,418 B** *(110.8 KiB/VM)* | **3.39×** *(1.32× vs pre-GC)* |
| **CMS Objects (200 nested objects + arrays)** | 100 | 211,927 B | 146,444 B | **288,604 B** *(281.8 KiB/VM)* | **1.97×** *(1.36× vs pre-GC)* |
| **Closures (500 × 4-capture closures)** | 100 | 56,618 B | 56,554 B | **72,458 B** *(70.8 KiB/VM)* | **1.28×** |

**Exact Heap Allocation Profile (`blood profile --release --alloc --heap-live` on `single_objects`):**
- VM-accounted live bytes (post-GC): **146,444 B (143.0 KiB)**
- Actual peak live heap: **298.0 KiB** (**2.08×** post-GC accounted bytes)
- Cumulative allocations across compile + run + GC: **1,600 allocations, 531.3 KiB** (350.1 B/alloc; **0 buffer copies**)
- Live heap at exit: **0 allocations, 0 B** (confirms zero leaks on VM drop)

**Note on workload-specific measurements:** The observed RSS-to-accounted ratios above (**1.28×–7.38×** across these five workloads) are **workload-specific measurements, not guaranteed upper bounds**. Allocator fragmentation, Vec spare capacity, execution stacks, source/compiler buffers, and host backing buffers can push process RSS higher on other workloads; hosts requiring hard process memory ceilings must enforce OS-level limits (e.g., cgroups/worker caps).

### 4.3 Engine vs Host Responsibility Boundary

| Concern | Engine Responsibility (`runnable`) | Host Responsibility (Turin / Runway / CMS) |
|---|---|---|
| **Script heap objects, strings, arrays, closures** | Enforced via `max_memory_bytes` + GC | Size `max_memory_bytes` with a 2×–3.5× RSS safety margin |
| **Host-owned backing buffers (images, HTTP bodies, DB rows)** | Only tracks 24 B `NativeSlot` handle | Enforce per-tenant byte/count quotas in host code (e.g., `examples/native_resources/guard.blood`) |
| **Source text & compiler memory** | Rejects malformed syntax; no source-size limit | Cap script source length (e.g., 64–256 KiB) before calling `compile` / `eval` |
| **Active CPU / infinite loops** | Enforced via `max_steps`, `max_call_depth`, `max_duration_ms` | Choose appropriate limits per trust tier; keep sync host calls bounded |
| **Suspended wall-clock deadlines, client disconnects, shutdown** | Pauses active timer; exposes `cancel(tok)` & `is_timed_out()` | Run external timers/selects; cancel pending I/O and call `vm.cancel(tok)` |
| **Dropped suspended VMs** | Dropping `Vm` frees VM memory but cannot notify host | Never drop a suspended VM without calling `vm.cancel(tok)` first (or wrap token in a host-side linear struct) |
| **Process-wide OOM / noisy neighbors** | Per-VM caps only | OS cgroups / worker memory limits / max concurrent suspended VMs |

---

## 5. Internal Verification (Zero Overhead in Release Builds)

### 5.1 Empirical Blood `0.0.30` Capabilities (Verified by Compiling & Running)

| Mechanism | Tested on Blood `0.0.30` | Actual Result | Usable for Zero-Overhead Release Checks? |
|---|---|---|---|
| `@cfg(test)` | `blood check` | **Rejected:** `syntax_error: unsupported word in this position: test` | **No** (not supported) |
| `debug_assert(...)` | `blood check` | **Rejected:** unbound identifier | **No** (not supported) |
| `requires` / `ensures` contracts | `blood build --dev` & `--release` | **Active in both `--dev` and `--release`** (traps with exit 101 `requires_violation` in `--release`) | **No** (stays active in release) |
| `dbg(expr)` | `blood build --release` | Prints nothing in release, **but still evaluates `expr`** and emits `warning[dbg_in_release]` | **No** (side effects & compute remain) |
| **LTO dead-stripping of uncalled `pub fn Vm.verify_*()`** | Already proven by `Vm.set_gc_stress` | Dead-stripped to **0 B** in `--release --lto full` when a host never calls it | **Yes — recommended** |
| **`blood test --asan` / `--guard`** | Ran all 43 workspace tests | **Passes cleanly:** `--asan` in **9.13 s**, `--guard` in **4.66 s** | **Yes — zero release cost** |
| **`@budget(max_heap_allocs: ..., max_buffer_copies: ...)`** | Documented in `blood guide perf` | Traps on allocation/copy regression when placed on private test wrappers | **Yes — zero release cost** |

### 5.2 Recommended Internal Invariant Design

Because Blood `0.0.30` has no `cfg(test)` and `requires`/`ensures` stay live in release, **do not sprinkle invariant checks inside `exec_loop`**. Instead:

1. **Add a single, uncalled-in-production `pub fn Vm.debug_check_invariants(vm: Vm) fails { EsError }`** (or keep it on a minimal inspection API) that tests call explicitly between steps and inside the lifecycle/fuzz harnesses. Under `--release --lto full`, hosts that never call it pay **0 bytes and 0 cycles** — the exact same pattern already proven by `Vm.set_gc_stress`.
2. **What `debug_check_invariants` should verify:**
   - **GC & free-list integrity:** Every slot in `free_strings`/`free_arrays`/`free_objects`/`free_closures`/`free_natives` has an even (dead) generation, is unique (no double-free), and is not referenced by any live root.
   - **Memory accounting exactness:** Re-sum all live heap slots + `programs` + `host_fns_bytes` + `retained` + `scope_roots` and assert it equals `vm.heap.mem_bytes` after GC (catches accounting drift immediately).
   - **Stack, frame & continuation consistency:** Every `NativeCont.frame_depth <= vm.frames.len()`, `NativeCont.stack_base <= vm.stack.len()`, `PendingState.None` when idle, and `scope_marks` strictly monotonic `<= scope_roots.len()`.
   - **Ownership consistency:** Every live `retained` slot has `generation` matching live state, and `free_retained` contains no live slots.
3. **Pair with Blood's runtime sanitizers & allocation budgets:** Run `blood test --asan` and `blood test --guard` in CI, and put `@budget(max_heap_allocs: 0)` on private test wrappers for hot paths that promise zero allocation (e.g., `HostStep.Done` scalar return, `Suspend` transition).

---

## 6. Test Quality (Coverage, Seeds, Shrinking, Corpora, Mutation)

### 6.1 Coverage Measurement (Empirically Tested)

- **Source-based line/branch coverage (`llvm-cov-19`): NOT available in Blood `0.0.30`.** Testing `blood build --release --pgo generate` + `readelf -S` + `llvm-cov-19 report` confirmed Blood `0.0.30` does **not** emit `__llvm_covmap` / `__llvm_covfun` sections (`error: failed to load coverage: no coverage data found`).
- **Practical alternative that WORKS today — PGO Function & IR-Block Coverage:**
  `blood build --release --pgo generate=/tmp/pgo` + `llvm-profdata-19 merge` + `llvm-profdata-19 show --all-functions --counts` produces exact execution counts for every `runnable.*` function and IR basic block.
  - **Empirical measurement on `conformance_runner` (34 cases):** **86 / 159 `runnable.*` functions hit (54.1%)**, **1,196 / 5,663 IR blocks hit (21.1%)**, immediately surfacing unexercised paths (`Vm.start_pending_call`, `Vm.drain_native_conts`, `Vm.call_native_get`, `ObjectObj.reindex`, etc.).
  - **Caveat:** Under `--release`, small inlined helpers (e.g., `Heap.charge`, `is_digit`) show 0 out-of-line hits because their counters are folded into callers. Tracking PGO function/block hit counts across the combined test+conformance+fuzz binary (or with `--opt 1`) gives a reliable, zero-code-change regression signal for untested code paths.

### 6.2 Reproducible Seeds, Automatic Shrinking & Regression Corpora

| Capability | Current State in `runnable-blood` | Recommended Upgrade (Blood `0.0.30` Native) |
|---|---|---|
| **Reproducible seeds** | `fuzz/main.blood` uses deterministic `seed` + `replay <seed>` (but CLI arg parsing has Bug #3). | Fix `fuzz` CLI flags (`--cases`, `--seed`, `--gc-stress`). For stateful/property tests, use `blood test (seed: u64, mut t: std.Tape)` + `--seed`/`--seeds`/`--replay bt1_...`. |
| **Automatic failure minimization (shrinking)** | **None** in `fuzz/main.blood`. | Use `pkg/verify` (`verify.property` / `verify.compare` / `verify.spec`) for lifecycle & differential tests (built-in tape shrinking), and add a ~60-line delta-debugging line/statement shrinker in `fuzz` for failing script strings. |
| **Permanent regression corpora** | `conformance/*.rn` (34) + `fuzz/corpus.txt`. | Add `verification/regressions/` storing minimized reproducers (both `.rn` scripts and `pkg/verify` `regress:` tokens) for every bug found (starting with Bug #1 and Finding #2). |
| **Vacuous-pass detection** | None. | Use `verify.ReachTracker` (`expect(.Sometimes, ...)`) in lifecycle & differential properties to assert every branch (suspend, cancel, revoke-mid-suspend, LIFO unwind, GC-during-suspend) was actually hit. |

### 6.3 Mutation Testing of Ordinary Language Semantics

Two complementary approaches work cleanly with Blood `0.0.30`:
1. **`pkg/verify` built-in mutation assertions:** `verify.breaks(mutant, proof, .{}).assert_caught()` verifies that targeted protocol/lifecycle mutants (e.g., skipping `exec_gen += 1`, omitting `native_revoke` gen bump, reversing LIFO cleanup order) are caught by the lifecycle property suite.
2. **External source-mutation runner (~150 LOC Python script in `verification/mutate.py`):** Temporarily applies targeted single-site mutations to copies of `runnable/{vm,compiler,value}.blood` (e.g., flipping `<`/`<=`, `==`/`!=`, disabling a `check_deadline()` or `reject_stale_native()` guard, removing `else` unwind) and runs `blood test --release` + `conformance_runner` to compute a **mutation kill rate**. Run weekly/overnight, never on every commit.

---

## 7. Continuous Verification Tiers

All timings below are grounded in actual measurements on this box (`main` at `37883aa`):

| Tier | Trigger | Commands / Workload | Measured / Estimated Time |
|---|---|---|---|
| **Tier 1: Fast** | Every commit / PR | `blood test` (dev, 43+ tests: **5.4 s**), `blood run --release conformance_runner` (**0.04 s**), `blood test --seeds 0:50` lifecycle+differential (**1.8 s**), `fuzz` 5,000 normal + 2,000 `--gc-stress` (**~0.5 s**) | **~8–12 s** |
| **Tier 2: Extended** | Pre-merge / daily | `blood test --release` (**13.5 s**), `blood test --asan` (**9.1 s**), `blood test --guard` (**4.7 s**), `blood test --seeds 0:500` lifecycle+differential (**~18 s**), `fuzz` 100k normal + 50k `--gc-stress` (**~8 s**), `mem_audit` RSS sanity check (**~2 s**) | **~1–1.5 min** |
| **Tier 3: Overnight** | Nightly cron | `fuzz` 5M normal + 1M `--gc-stress` (**~6 min**), `blood test --fuzz 300s` on taped lifecycle/differential properties (**5 min**), differential build matrix (`--dev` vs `--release` vs `--opt z --lto full`), PGO function/block coverage diff (**~1 min**), sampled mutation testing (**~15–30 min**) | **~30–45 min** |
| **Tier 4: Blood Toolchain Upgrade** | Every Blood version bump (e.g., `0.0.30` -> `0.0.31`) | Full Tier 2 + `blood build --release --opt z --lto full` stripped binary size check (all 4 host profiles vs `MEASUREMENTS.md`) + `size_of<Vm>()` / `size_of<HostStep>()` checks + `benches/main.blood` interleaved median-of-49 regression gate + `blood profile --alloc --heap-live` leak check + differential conformance across `--dev`, `--release`, `--opt z --lto full` | **~5–8 min** |

---

## 8. Performance Comparison: Runnable vs Luau

### 8.1 Reproducible Benchmark Suite Design

To evaluate Runnable fairly for **Turin harnesses, Runway request handlers, and CMS plugins**, the suite should compare three targets under identical workloads, outside the shipped binary:
1. **Runnable** (Blood `0.0.30`, `--release` and `--release --opt z --lto full`)
2. **Luau via `mlua`** (Rust `--release`, `mlua` with `luau` + `vendored` + `serialize`) — directly matches Turin's Rust + Luau architecture
3. **Direct C++ Luau embedding** (`clang++ -O3`, minimal sandboxed `lua_State` / `lua_newthread`) — separates `mlua`/Rust bridge overhead from Luau's own VM cost

**Workloads:**
- **Microbenchmarks:** `fib(20)` + closures (dispatch/calls), 1,000 host calls (boundary crossing), property get/set & object creation, string interpolation/concatenation.
- **Realistic Turin harness:** Policy/event evaluation over 20 orders with `else`/`pcall` failure recovery, host logging, and capability checks.
- **Realistic Runway / CMS handler:** Filter/map/sort 50 articles, build interpolated slugs, serialize JSON response, invoke host hook — measured **both warm (precompiled) and cold (fresh VM + compile + run + JSON)**.
- **Memory & footprint:** 1,000 idle VMs RSS, 100 warm object-heavy VMs RSS, 1,000 suspended VMs / coroutines RSS, stripped binary size.

### 8.2 Live Pilot Results: Runnable vs Luau (`mlua 0.12.3` / `luau 0.748`)

*Status: **Pilot** (4 comparable workloads + idle memory + stripped binary size, measured on this box; harnesses in `verification/runnable_pilot/` and `/workspace/runnable-lang02/verification/luau_pilot/`; median of 25 warm runs / 15 cold runs after warmup).*

| Metric / Workload | Runnable (Blood `0.0.30`, `--release`) | Luau via `mlua 0.12.3` (Rust `--release`) | Comparison |
|---|---:|---:|---|
| **W1: `fib(20)` + 100 closures (warm)** | **2,327.8 µs** | **827.7 µs** | Luau **2.81× faster** |
| **W2: 1,000 host calls (warm)** | **236.1 µs** *(236 ns/call)* | **66.9 µs** *(67 ns/call)* | Luau **3.53× faster** |
| **W3: CMS handler — 50 articles filter/map/sort + JSON (warm)** | **84.3 µs** | **71.0 µs** | Near parity (Luau **1.19× faster**) |
| **W3: CMS handler — cold VM + compile + run + JSON** | **74.1 µs** | **532.0 µs** | **Runnable 7.18× faster** |
| **W4: Turin policy hook — 20 orders + `else`/`pcall` recovery (warm)** | **20.6 µs** | **44.8 µs** | **Runnable 2.17× faster** |
| **Idle memory per VM (1,000 live VMs, `VmRSS` delta)** | **930 B** *(908 KiB / 1,000)* | **198,537 B** *(193.9 MiB / 1,000)* | **Runnable 213× smaller** |
| **Stripped binary size (full pilot harness, plain `--release`)** | **522 KiB** *(208–228 KiB w/ `--opt z --lto full`)* | **2,006 KiB** *(~2.0 MiB)* | **Runnable 3.8×–9.6× smaller** |

**Honest caveats on the pilot:**
- `mlua`'s `Lua::new()` initializes Luau's standard libraries and Rust registry tables (~450 µs and ~194 KiB/VM). A direct C++ Luau host pooling one `lua_State` and spawning `lua_newthread` coroutines would substantially reduce per-request startup and idle memory, though at the cost of shared-VM isolation.
- In W3 warm, `mlua` serializes via `serde_json` across the FFI boundary; Runnable uses its built-in `to_json`. In W3 cold, Runnable's fresh 904 B VM skips GC completely, making cold W3 slightly faster than warm W3 (which periodically triggers GC across 25 uncollected iterations).
- In W4, Runnable's built-in `else` recovery has zero closure/frame overhead compared to Luau's `pcall`, which explains Runnable's 2.17× lead.

---

## 9. Challenging Assumptions & Inherited Limitations

### Assumptions Worth Challenging

1. **"We need a full independent reference interpreter."** — *Challenge:* For Runnable's deployment targets, lifecycle/GC/suspension/callback bugs are far more dangerous than arithmetic/precedence bugs. A stateful lifecycle model + 5-axis self-differential fuzzer gives 10× the bug-finding ROI at a fraction of the maintenance cost. Defer any reference interpreter to a tiny (~400 LOC) pure-core oracle only if untrusted third-party scripts become primary.
2. **"We need `llvm-cov` line coverage before trusting the suite."** — *Challenge:* Blood `0.0.30` doesn't emit `__llvm_covmap`, and waiting for it stalls real gains. `--pgo generate` + `llvm-profdata-19` already gives function/IR-block hit counts, and `pkg/verify`'s `ReachTracker` directly measures semantic state-machine coverage (which line coverage often misses anyway).
3. **"`max_memory_bytes` is a hard per-tenant RSS cap."** — *Challenge:* It is a **VM-heap accounting cap**, not an OS RSS cap. Measured RSS is 1.28×–7.38× accounted bytes. Documenting and budgeting for that multiplier is far simpler and healthier than contorting the VM to wrap every Blood `Vec` allocator.
4. **"Chasing Luau's tight-loop microbenchmark speed should drive architecture."** — *Challenge:* The pilot shows Runnable already wins decisively where embedded request/plugin hosts actually hurt: **cold per-request VM startup (7.2× faster)**, **idle VM density (213× smaller)**, **binary footprint (4×–9× smaller)**, and **error-recovery hooks (2.2× faster)**. Preserve simplicity and isolation rather than adding JIT/IC complexity.

### Limitations Inherited from Blood `0.0.30`

- **No `@cfg(test)` or `debug_assert`** — release-safe internal checks must rely on LTO dead-stripping of uncalled `verify_*` helpers.
- **No `llvm-cov` source-based line/branch coverage** — limited to PGO IR-block counts (with release inlining skew).
- **No `--tsan` need yet, but `--ubsan` is C/Obj-C only** — Blood checks arithmetic/bounds natively; `--asan` and `--guard` are the primary native memory-safety sanitizers.
- **`std.sys.Clock` wall-clock tests** — active-duration tests should migrate to `std.sys.Clock.TestControl` for deterministic millisecond-boundary verification.

---

## 10. Recommended Implementation Order

| Priority | Work Item | Est. Effort | Expected Confidence Benefit |
|---|---|---:|---|
| **1** | **Fix the 3 confirmed bugs/quirks from this assessment** (Bug #1: poisoning while suspended strands `native_conts`; Finding #2: decide & test `resume`/`resume_fail` invalid-value contract; Bug #3: `fuzz/main.blood` `--cases` CLI parsing; plus `make_room` in `retain`/`obj_set`/`arr_push` & `set_limits` checks) | **0.5 day** | Eliminates real resource-leak and CLI footguns immediately before scaling up testing. |
| **2** | **Productionize the Stateful Lifecycle Reference Model (`verification/lifecycle/` + `pkg/verify`)** — full 16-action alphabet, `ReachTracker`, automatic shrinking, `regress:` corpus, covering 2 VMs, scopes, handles, native revoke, suspension, nested callbacks, and `Clock.TestControl` timeouts | **2–3 days** | **Highest single ROI.** Systematically tests the exact cross-feature state space where Bug #1 and Finding #2 lived. |
| **3** | **Add 5-Axis Differential Harness & Extend `fuzz/`** — compare normal vs `gc_stress`, fresh vs reused, `eval` vs `run`, sync vs suspended/resumed, and add suspension/callback/native-resource generators + simple script shrinker to `fuzz/` | **2 days** | Catches subtle GC-rooting, state-leak, and save/restore bugs across thousands of generated scripts. |
| **4** | **Add LTO-Dead-Stripped `Vm.debug_check_invariants()` + `@budget` Wrappers** — verify GC free-lists, exact `mem_bytes` accounting, stack/frame/continuation bounds; wire into lifecycle & fuzz suites | **1–1.5 days** | Turns silent internal corruption or accounting drift into immediate, localized test failures with 0 B release cost. |
| **5** | **Wire Continuous Verification Tiers (Fast / Extended / Overnight / Toolchain Upgrade)** — add a single runner script + PGO function/block coverage report + `--asan`/`--guard` gates + `mem_audit` RSS regression check | **1 day** | Makes verification repeatable on every PR, nightly, and on every Blood toolchain upgrade. |
| **6** | **Expand Runnable vs Luau Benchmark Suite** — add direct C++ Luau target (pooled `lua_newthread` vs isolated `lua_State`), suspended-memory comparison, and full Turin/Runway/CMS JSON workloads | **1.5–2 days** | Gives an apples-to-apples, reproducible baseline for architectural decisions without touching engine code. |
| **7 (Optional / Deferred)** | **Sampled Mutation Testing Script (`verification/mutate.py`) & Tiny Pure-Core Reference Interpreter (~400 LOC Python)** — run overnight only if third-party untrusted scripts become a primary deployment requirement | **2–3 days** | Quantifies test-suite kill rate on language semantics; lower priority than items 1–6. |

**Total core roadmap (Items 1–6): ~8–10 engineering days**, keeping `runnable/` small, unchanged in semantics, and free of release-build testing overhead.
