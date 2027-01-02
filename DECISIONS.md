# Runnable 02 — Design Decisions, Deviations & Checkpoint Mapping

The primary size reference is `min_host_without` (59,568 B). The current official incremental footprint is **221,184 B (216 KiB)**. `MEASUREMENTS.md` retains the earlier `host-plain` measurements as historical/alternative figures.

This document records the concrete implementation decisions made for Runnable 02, where they settle open questions from *Runnable · 02 · Language foundations*, and the mapping from every checkpoint item to its automated test.

## 1. Key Decisions & Tradeoffs

### 1.1 Implicit `this` callback rule (leanest rule)
- **Rule:** Inside a call's argument list, an argument is desugared into a 1-parameter closure `fn (this) => <arg>` **if and only if** the argument expression starts with `this`, `!this`, or `-this` (e.g., `customers.map(this.name)`, `orders.filter(!this.archived)`, `nums.map(-this)`, `xs.filter(this > 2 && this < 10)`).
- **Edge behavior:** An expression where `this` appears only deeper inside a call (e.g., `xs.map(format(this))`) is **not** auto-wrapped; write `xs.map(fn (x) => format(x))` or `xs.map(this -> format())`.
- **Why:** Zero lookahead/backtracking in the single-pass compiler, zero ambiguity with nested calls (`a.map(this.items.filter(this.ok))` works naturally because each call checks only its own argument start), and tiny code size.

### 1.2 Declaration before use & direct self-recursion
- **Rule:** Every variable and function must be declared before use. No hoisting, no TDZ, no forward references, no mutual recursion.
- **Direct self-recursion:** Supported for named `fn name(...) { ... }` declarations by binding `name` to callee slot `0` (`depth: 0, readonly: true`) before compiling the body (~3 lines of compiler code, zero runtime cost).
- **Mutual recursion:** Rejected at compile time with `undeclared identifier`.

### 1.3 Recovery grammar (`else`) and expression-position `fail`
- **Lowest precedence:** `else` binds looser than all other operators (including `+`, `??`, `||`, `->`), so `"prefix:" + load() else "fallback"` protects the entire preceding expression without mandatory parentheses. Ordinary grouping `("prefix:" + (load() else "fallback"))` overrides.
- **Forms:**
  - `expr else fallback_expr`
  - `expr else { ... }` (must exit via `return` or `fail`, verified at compile time)
  - `expr else (err) { ... }` (binds failure value to `err`; must exit via `return` or `fail`)
- **Expression-position `fail`:** Supported (~3 lines in prefix expression parser), enabling `x ?? fail "missing"` and `ok || fail "denied"`.

### 1.4 Zero-cost failures on the success path & terminal errors
- **Success path:** `OP_PUSH_RECOVER` / `OP_POP_RECOVER` are emitted **only** around expressions protected by `else`. Normal calls and host calls perform zero per-call error checks beyond checking `HostOut.failed`.
- **Terminal vs recoverable:** `EsError.Failed` (from `fail` or host `AppFail`) unwinds to the nearest `RecoverHandler`. Runtime type errors, permission denials, and sandbox limits (`StepLimit`, `MemoryLimit`, `TimeLimit`, `CallDepthLimit`) are **terminal**, bypass all `else` handlers, clean up VM state via `abandon()`, and leave the VM ready for a fresh host run.

### 1.5 Collection callbacks: In-VM `CallbackIter` vs Native Re-entry (Measured)
We implemented and measured **both** approaches on Blood `0.0.28` (`--release` for speed, `--opt z --lto full --strip-blame` stripped for size):

| Metric | Native re-entry loops | In-VM `CallbackIter` | Delta |
|---|---:|---:|---:|
| CLI stripped size (`--opt z --lto full --strip-blame`) | 305,408 B | 309,504 B | +4,096 B (+1 ELF page) |
| `order` warm median (1,000 iters) | 1,480 ns/iter | 1,456 ns/iter | -1.6% (noise/parity) |
| `objects` warm median (callback-heavy, 1,000 iters) | 319,565 ns/iter | **266,601 ns/iter** | **-16.6% faster** |
| Native `exec_loop` recursion on HOFs | Yes (per element) | **None** | Unlocks future suspension |
| Net LOC in `runnable/vm.blood` | baseline | +210 lines | Small, flat state machine |

- **Decision:** **Keep in-VM `CallbackIter`** for all 7 array HOFs (`filter`, `map`, `flatMap`, `find`, `some`, `every`, `reduce`) when given a script closure. It is **faster** on callback-heavy workloads, costs only 1 ELF page (+4 KiB, while total binary is still 16.4 KiB smaller than baseline), cleanly unwinds on `else` failure, roots all live state in `Vm.gc`, and prepares the VM for future suspension without implementing suspension yet. (see `85da2f6` below for the later host-function callback change; `sort` keeps its merge-sort loop.)

### 1.6 Pipeline operator `->`
- Provisional spelling `->` retained from the brief.
- Lowers `lhs -> f(a, b)` directly via `OP_SWAP` + `OP_CALL` (evaluating `lhs` once as the first argument to `f`), with zero runtime pipeline object.

### 1.7 Single-pass compiler rewrite & ES-compat removal
- Rewrote `lexer.blood`, `bytecode.blood`, and `compiler.blood` from scratch; removed `Undefined`, `Empty`, `CellObj`/open-upvalue machinery, `var`/`const`, `===`/`!==`, single-quoted strings, `try/catch/finally`, and hoisting/TDZ. Net Stage 1 diff removed >2,200 lines.

---


### 1.8 Historical Footprint Diet (ES-Baggage Removal — Saved 52.0 KiB)

Historical record; several removed features were subsequently restored (see section 1.9).

After initial `lang-02` (`237,568 B` incremental vs `min_host_without`), symbol profiling revealed ES-era leftovers and heavy `std` dependencies. Three surgical cuts reduced incremental size to **`184,320 B` (-27.4% vs Runnable 01)**. The historical `host-plain` figures were `221,184 B` and `167,936 B`, respectively.
- **Stage A (-24.0 KiB):** Removed the 7 duplicate native array HOF loops (all closure callbacks run through `CallbackIter`), replaced full-Unicode `std.text.lower`/`upper` (which pulled in ~13 KiB of Unicode tables + `map_case_utf8`) with ASCII case folding, and replaced `std.text.split` (2.5 KiB) with a small slice loop.
- **Stage B (-16.0 KiB):** Stripped ES-module `resolve_import`, `Instance`, `exports`, `scripts`, `add_script`, `set_root`, `ImportAttr`, `Resolved`, `Host.resolve`, and `OP_EXPORT` while Section 15 stays open. Kept minimal `import { sym } from "mod";` bound directly to `vm.mount(mod, syms)`. *(Test adjustments: removed `set_root` check in `hardening`; `probes` and `benches` return functions/values directly as completion values instead of `export`.)*
- **Stage C (-12.0 KiB):** Removed ES `arr.sort` + `Vm.invoke_callback` (eliminating the last native `exec_loop` re-entry), `parse_canonical_index` (ES `arr["0"]` string-index coercion), `ArrayGlobal` (`Array.isArray`), `Object.values`/`Object.entries` (kept `Object.keys`), `concat_text`, `TextBuf.path` cycle-tracking vector, and replaced `str.find`/`str.contains` (which pulled in 3 KiB of `std` SIMD substring searchers) with a 15-line byte scan.

**Remaining big areas requiring a design decision to shrink further:**
1. **IEEE-754 float parsing & Ryu formatting (`~37 KiB`):** `std.num.parse_f64_bytes` + `std.push_f64_ryu` code (`10.6 KiB`) + lookup tables (`~26.8 KiB` in `qconst_val_*`). Shrinking this requires either integer-only numbers or accepting non-shortest/simpler float formatting.
2. **Single-pass compiler (`~28.8 KiB`):** `parse_stmt_inner` (7.6 KiB), `parse_prefix` (6.0 KiB), `parse_precedence`/`parse_expr` (5.1 KiB). Splitting or simplifying syntax (e.g. dropping `for (x in xs)` or `match` or compound assignments) would trade language ergonomics for ~3–6 KiB.
3. **Built-in JSON parser & serializer (`~8.5 KiB`):** Moving `JSON.parse`/`JSON.stringify` to a host capability would save ~8.5 KiB if not every host needs JSON built in.
4. **Remaining `std.text` UTF-8 helpers & `Vm.call_builtin` (`~24 KiB`):** `slice`/`char_count` UTF-8 indexing, `Math`, and `Object.keys`.


### 1.9 Restored Features & String Benchmark Decisions (Above the 180 KiB Lean Baseline)
Building on the `184,320 B` (180.0 KiB, vs `min_host_without`; historically 164.0 KiB vs `host-plain`) lean baseline (`4e08c3d`), each restored feature was implemented, tested, and measured in isolation:
- **Linear-time `std.text.find` / `contains` (`3c1a346`, `+8,192 B`):** Independent benchmarks showed the naive O(n·m) byte scan was 13×–22× slower on 1 KiB–1 MiB strings and **6,379× slower** on worst-case `"aaa...ab"` (22.0 ms vs 3.45 µs), creating an unaccounted quadratic sandbox-budget hole. Restored `std.text.find` / `s.contains` while keeping our streaming `split` loop (avoids `std.text.split`'s intermediate `Vec<str>` allocation and is 4.1× faster on 64 KiB Unicode separators). Also added `"sum"` to `Vm.builtin_work` array charging.
- **Unicode-aware `toLowerCase` / `toUpperCase` (`a5b3328`, `+20,480 B` isolated / `0 B` shared with host):** Restored `std.text.lower`/`upper`. Measured on a minimal host that itself calls `std.text.lower`/`upper`: marginal delta is **`0 B`** (100% deduplicated by LTO with the host).
- **Generic `type(value)` global (`3f130c6`, `+0 B` stripped):** First-class built-in function returning runtime value categories: `"null"`, `"bool"`, `"number"`, `"string"`, `"array"`, `"object"` (objects + `Object`/`JSON`/`Math` globals), and `"function"` (closures, host functions, and `type` itself). Replaces `Array.isArray`.
- **Stable native `arr.sort()` (`ab5120e`, `+0 B` stripped):** Non-mutating stable bottom-up merge sort for homogeneous arrays of numbers OR strings only (no JS coercion). Mixed types, non-number/non-string elements, or `NaN` raise a **terminal `RuntimeError`** (consistent with strict `+` and `<`). Charges `O(n log n)` steps to the VM step budget.
- **`arr.sortBy(fn)` via in-VM `CallbackIter` (`d7e77f7`, `+0 B` stripped):** Extracts keys using the existing flat `CallbackIter` state machine (zero native `exec_loop` re-entry, clean `else` unwind), then stably sorts a copy of the items by homogeneous number or string keys (`items.sortBy(this.price)`, descending via `items.sortBy(-this.price)`).
- **Deferred — arbitrary comparator callbacks `arr.sort(fn (a, b) => ...)`:** Deferred. Keeping it suspension-ready (no native `exec_loop` re-entry) would require a multi-phase merge-sort state machine inside `CallbackIter` (~150 LOC, estimated `+2–4 KiB` and higher state complexity), whereas `sort()` + `sortBy(this.key)` cover the vast majority of real scripts at `+0 B` incremental cost.

---

## 2. Checkpoint → Test Mapping

Every check in *Runnable · 02 · Language foundations* (Sections 6, 11, and 14) plus host probes is mapped below to its automated unit test in `runnable/tests.blood` and conformance script in `conformance/*.rn`.

| Spec Section | Checkpoint Check | Unit Test (`runnable/tests.blood`) | Conformance (`conformance/`) |
|---|---|---|---|
| Sec 2–5 | Shadowing, object/array reference semantics, spread copy, string interpolation & `\${`, truthiness table | `sec02-05: shadowing, references, spread, interpolation, truthiness table` | `01_values_and_literals.rn`, `02_strings_and_interpolation.rn`, `13_objects_shorthand_and_optional_chain.rn` |
| Sec 6 | Values, `let` bindings, block scope, semicolons, braces | `sec06: values, bindings, scope, semicolons, braces, equality, addition, absence, short-circuit` | `05_bindings_and_shadowing.rn`, `06_const_keyword_rejected.rn`, `23_old_es_keywords_rejected.rn` |
| Sec 6 | Strict `==`/`!=` (no `===`), strict `+` (num+num / str+str only), strict `<`/`>` | `sec06: ...` | `03_strict_arithmetic_rejects_str_plus_num.rn`, `04_strict_comparison_rejects_mixed.rn`, `24_strict_equality_tokens_rejected.rn` |
| Sec 6 | Absence (`null` only), `?.`, `?[`, `??` preserving `0`/`false`/`""`, short-circuit `&&`/`||` | `sec06: ...` | `13_objects_shorthand_and_optional_chain.rn`, `26_null_coalescing_preserves_falsy.rn` |
| Sec 11 | Named/expression/arrow `fn`, one-pass parameter defaults, extra/missing args | `sec11: functions, defaults, value-capture closures, GC survival, composition chain` | `14_pipeline_and_implicit_this.rn`, `29_collection_all_methods.rn` |
| Sec 11 | Value-capture read-only closures, loop capture, mutation rejected, GC survival | `sec11: ...` | `10_closures_value_capture.rn`, `11_closure_mutation_rejected.rn` |
| Sec 11 | Direct self-recursion allowed; forward references & mutual recursion rejected | `functions: direct self-recursion works, forward references and mutual recursion rejected, implicit this rules` | `07_declaration_before_use_fn.rn`, `08_direct_self_recursion.rn`, `09_mutual_recursion_rejected.rn` |
| Sec 11 | Implicit `this` callbacks & `->` pipeline composition | `functions: ...` & `callbacks: nested in-VM iteration...` | `12_arrays_and_methods.rn`, `14_pipeline_and_implicit_this.rn` |
| Sec 14 | `if/else`, `match` expression (single subject eval, arm short-circuit, `_`), `while`, `for (x in xs)`, `break`/`continue` | `sec14: control flow, match, loops, failure propagation, all 3 recovery forms, terminal errors` | `15_match_expression.rn`, `16_loops_break_continue.rn` |
| Sec 14 | `fail` propagation, `else expr`, `else { ... }`, `else (err) { ... }`, lowest-precedence `else`, recovery block must exit | `sec14: ...` | `17_recovery_else_value.rn`, `18_recovery_else_block_and_err.rn`, `19_recovery_lowest_precedence.rn`, `20_recovery_block_must_exit.rn` |
| Sec 14 | Expression-position `fail` (`?? fail`, `|| fail`), terminal runtime errors & limits never caught by `else` | `sec14: ...` & `hardening: ...` | `21_fail_in_expression_position.rn`, `22_terminal_runtime_error_not_caught.rn` |
| Callbacks | Nested in-VM `CallbackIter` (`map`/`filter`/`sum`), `else` inside & outside callbacks | `callbacks: nested in-VM iteration and else recovery inside and outside callbacks` | `29_collection_all_methods.rn` |
| Probes | Turin expired grant, delegated read-only DB, isolated journal; Runway route; CMS publication rule | `probes: Turin governed expiry, delegated read-only DB, isolated journal, Runway route, CMS rule` | — |
| Hardening | Step/memory/time/nesting/call-depth limits, `set_limits`, `retain`/`release` handles, GC pressure | `hardening: limits, set_limits, set_root, handles, nesting depth, GC pressure` | — |

## Redundancy and inefficiency review (lang-02, from `49a4267`)

- **Dead code removed (`74d51b9`):** `LoopCtx.recover_depth` and `FnState.recover_depth` were written but never incremented or read (they were presumably meant to drop recovery handlers on `break`/`continue`, but a handler is already popped when its failure is raised, and a `break`/`continue` out of a recovery block leaves no live handler behind: a later `fail` is still uncaught, checked by probe). `parse_recovery_body` was an exact copy of `parse_block` and now calls it. `to_array_index` had an unused `Heap` parameter. Stale comments referring to removed exports, upvalues, the removed native `invoke_callback`, and "ES string conversion" were corrected. No behaviour change.
- **Bug fixed (`85da2f6`):** the builtin diet in `cfda60d` removed the native callback loops, and with them support for **host-function callbacks**. `[1, 2].map(read)` with an imported capability failed with "array.map requires a function callback", although DECISIONS said host callbacks fall back to the native loop. Host callbacks now run through the same `CallbackIter` state machine: each step calls the host directly (no closure frame, no native `exec_loop` re-entry), and a recoverable host failure unwinds to the nearest `else` exactly as for script callbacks. Terminal host errors stay terminal. Regression tests cover map/reduce/sortBy/some/nested callbacks and recovery.
- **Accounting gaps fixed (`85da2f6`):** `==`, `!=`, `<`/`<=`/`>`/`>=`, `match` arms (which emit `OP_EQ`), `arr.includes`, and string-key `sort`/`sortBy` comparisons scanned whole strings but charged one step. They now charge one step per 256 bytes of the two strings (skipped when both operands are the same interned string). Tests check that repeated comparisons of 200 KB strings exhaust a 2,000-step budget.
- **Size:** minimal-host incremental stripped size (`--release --opt z --lto full --strip-blame`) vs `min_host_without`: 212,992 B → 217,088 B (+4,096 B, one ELF page), mostly the host-callback driver. Historical/alternative vs `host-plain`: 196,608 B → 200,704 B. No speed benchmarks were rerun, per Jayadeep.
- **Questions left at that point:** interned method IDs, reclaiming `vm.protos` / `vm.host_fns` entries from earlier runs, `get_str` clones, and stale error-message wording. These were addressed in the subsequent passes recorded below.

## VM memory bounds & borrowed string reads (lang-02, from `cc73cb2`)

- **Unbounded VM memory fixed (`70158ad`):**
  - `vm.host_fns` is deduplicated by `(module, name)` via linear scan on import, and each distinct entry is charged against `max_memory_bytes` (`48 + mod.len() + name.len()` bytes) and re-accounted in `Vm.gc()`. Consequence: importing the same `(module, name)` twice now yields the same `HostFn` id, so `f1 == f2` is `true` (more consistent than distinct ids per import).
  - `vm.protos` remains a flat single-index `Vec<Proto>` (keeping `exec_loop` at one array lookup per instruction) backed by `free_protos` and a `LoadedProgram` table (`programs` / `free_programs`), removing `Proto.proto_base`. Each compiled `Program` gets a unique `id`.
  - Lifecycle: (1) `vm.eval` immediately frees its program when no closures can escape (single-proto script, or scalar return with no live retained handles); (2) `vm.run(prog)` caches at most 1 unreferenced `last_run_slot` so warm `vm.run(same_prog)` reuses the loaded program with zero cloning, while switching to another `Program` immediately evicts the previous cached slot; (3) any program that may have escaped closures stays live until `Vm.gc()` finds no active frame or live `ClosureObj` referencing it, then sweeps its proto slots back to `free_protos`. All loaded program bytecode/constants are charged to `vm.heap.mem_bytes`.
- **Borrowed string views on read (`e50bf19`):**
  - Eliminated `Heap.get_str` / `read_const_str` clones on `OP_LT`..`OP_GTE` and `sort`/`sortBy` (via `Heap.cmp_str`, also removing redundant `str_gt`), `OP_GET_GLOBAL`, `OP_GET_PROP`, `OP_PREP_METHOD`, `OP_CALL_METHOD` closure/host fast paths, `OP_SET_PROP` / `OP_SET_INDEX` existing-key updates (via `Heap.obj_find` + `Heap.obj_set_at`), `OP_GET_INDEX` object string keys, `concat_top` right operand, `arr.join` string separator, `JSON.parse` (removed double clone via `move src`), and string methods (`trim`, `toLowerCase`, `toUpperCase`, `slice`, `replace` including no-match reuse, `includes`, `startsWith`, `endsWith`, `split` without separator).
  - Remaining clones forced by ownership or Blood's whole-struct borrow rules: `load_const` / `bind_import` / `OP_SET_PROP` new-key insert / `Vm.as_str` / `Value.to_str` (owned string required).
- **Size & reference host note:** `min_host_with_final` stripped (`--release --opt z --lto full --strip-blame`): `276,656 B` → `280,752 B` (`+4,096 B`, 1 ELF page; `+4,096 B` from VM memory management, `+0 B` from string borrows). Incremental size is **`221,184 B` (216 KiB)** vs the primary reference `min_host_without` (`59,568 B`). Historical/alternative figure: `204,800 B` vs `host-plain` (`75,952 B`).


## Efficiency & Baseline Pass (2027-01-01, starting from `1b54e04`)

### Kept Optimizations & Features (Each in Its Own Commit)
1. **`e650f97` — Compile-time interned `u8` method IDs (Section 1):**
   - Added `MID_UNKNOWN = 0` .. `MID_MAX = 30` and `lookup_method_id` in `bytecode.blood`.
   - `OP_CALL_METHOD` emits `[OP_CALL_METHOD, cid_lo, cid_hi, mid, argc]` (5 bytes). `OP_PREP_METHOD cid` still resolves ordinary object properties matching built-in names (`obj.map`, `obj.trim`) before falling through to built-ins.
   - `try_start_array_iter`, `builtin_work`, and `call_builtin` dispatch on `mid: u8`; `read_const_str` is only called on error paths.
   - **Size delta (stripped `--opt z --lto full --strip-blame`):** **+0 B** (`280,752 B` unchanged).
   - **Speed delta:** up to `-13.4%` on `collection_hof_100` and `-8.4%` on `str_ops_500` (`--release`).
2. **`da31972` — Zero-copy receiver borrowing in `str.split` and `.Str` arg borrowing in `str.replace` (Section 2):**
   - Removed the last non-API `Heap.get_str` clone in `vm.blood` by re-borrowing `vm.heap.strings.get_view(sid)` per piece in `str.split` (preserving eager `MemoryLimit` enforcement without buffering pieces in an intermediate `Vec`), and borrowed `.Str` arguments in `str.replace`.
   - **Size delta:** **+0 B** (`280,752 B` unchanged).
3. **`cc4438e` — Zero-allocation `for (key, value in obj/arr)` iteration (Section 4):**
   - Added 2 opcodes (`OP_ITER_LEN = 81`, `OP_ITER_ENTRY = 82`) reusing `ObjectObj.keys`/`vals` insertion-order storage and array indexing directly. No intermediate `Object.entries` array and no general iterator protocol.
   - Single-variable `for (x in xs)` stays array-only. Supports both objects (`(key, value)` in insertion order) and arrays (`(index, value)`), `break`/`continue`, and per-iteration closure capture.
   - **Size delta:** **+0 B** (`280,752 B` unchanged).

### Investigated & Rejected / Deferred
- **Remaining string clones (Section 2):** `load_const` (constants cloned into heap strings), `bind_import`, `OP_SET_PROP` new-key insert, `Value.to_str`, `Vm.as_str`, and `JSON.parse`/`stringify` outputs require owned strings by ownership semantics. Keeping `Heap.strings` uniform avoids adding a `ConstStr(prog, cid)` variant and dual string representation for a rare case (multi-hundred-KB embedded string literals).
- **Substring search & budgets (Section 3):** Confirmed native `std.text.find` / `s.contains` and streaming `split` are already in place (no O(n·m) fallback). Audited execution budget charging across string ops, `JSON.parse`/`stringify`, `Object.keys`, array `join`/`includes`/`slice`/`sum`/`sort`/`sortBy`/`flatMap`, spread, and string comparisons; all scale proportionally with work.
- **Legacy baggage (Section 8):** All opcodes in `bytecode.blood` are live; no dead `EsError` variants. The two remaining ES-worded error messages were replaced in `db8a93b` with accurate Runnable wording: `capability import is only allowed at top level` and `for (x in xs) requires an array; for (k, v in ...) accepts an array or object`.
- **Host-extension features (Section 11):** Intentionally not implemented in this pass; architectural risks are documented in `GAPS.md`.

## Pre-host baseline decisions (2027-01-01)

- **Primary size reference:** Use `min_host_without` (`59,568 B`), the minimal counterpart of `min_host_with_final`. The official incremental footprint is `221,184 B` (`216 KiB`). Retain `host-plain` figures only as historical/alternative measurements (see `MEASUREMENTS.md`).
- **Single string constant representation:** Keep the current single string constant representation. Adding the complexity of a second string representation is not justified by the rare case of very large string literals, where the constant is stored twice: once in the program's constant pool and once in the runtime heap.
- **Memory cap:** `Limits.max_memory_bytes` covers VM-accounted memory only, not total process memory. Outside the cap are host source text, transient lexer/compiler buffers, `vm.mounted`, the execution stacks (`stack`, `frames`, `recover_handlers`, `iters`), and Vec spare capacity.
- **Watch list:** Monitor the small size-optimized sorting regressions: `sort_nums_100` `+4.6%` and `sort_strs_100` `+4.5%`, both likely within noise (see `MEASUREMENTS.md`).
- **Host execution model:** Preserve the existing non-reentrant execution model. Future architecture work will investigate VM-managed native-to-script callbacks and host-controlled suspension, ideally through a common mechanism. Implementation waits for a separate design brief.

---

## Host Bindings and Import Foundations (`host-bindings`)

### 1. Chosen Runtime Mechanism: Approach A (Entry-Function Parameters + Sparse Entry Slot Remap)

We evaluated three runtime designs for unifying automatic host bindings and explicit static imports:

| Criterion | Approach A: Entry-function parameters (Chosen) | Approach B: Dedicated indexed bindings | Approach C: Runtime dictionary |
|---|---|---|---|
| New VM opcodes | **0** (reuses `OP_GET_LOCAL` + `OP_GET_CAPTURE`) | +1 (`OP_GET_BINDING`) | +1 or `OP_GET_GLOBAL` lookup |
| New GC roots / VM state | **0** (live on operand stack & closure captures) | New per-frame binding table or heap `BindingEnv` | Per-VM/per-run rooted map |
| Hot-path read cost | Identical to local variable (~99.6 ns / 1k reads vs ~99.1 ns local) | Extra table indirection | Hash/string lookup per read |
| Sparse resolution | **Exact** (`Program.bindings` contains only referenced names) | Exact | Dynamic (no static inspection) |
| Compile-time read-only | **Free** (`Local.readonly = true`) | Requires separate check | Runtime check only |
| Snapshot closures across reuse | **Free** (existing value-capture `OP_CLOSURE`) | Must duplicate capture or pin whole env | Broken by mutable shared dict |
| Stripped binary delta (`opt z`) | **+0 B** (plain host) / **+8,192 B** (bindings host) | Larger (new opcode + VM/GC rooting) | Larger + pulls hash map into VM |

**Why Approach A wins:** Entry-function parameters eliminate an entire parallel concept in the VM, GC, and closure subsystem. Both explicit imports and referenced automatic host bindings become ordinary read-only parameter slots on the synthetic `<script>` entry function. There are zero new VM instructions, zero new GC roots, and zero runtime branches in `exec_loop`.

### 2. Internal Representation & Sparse Resolution

- **Entry frame layout:** Slot `0` is the entry closure. Explicit static `import` declarations occupy slots `1..=K` in declaration order. Referenced automatic host bindings occupy slots `K+1..=K+B` in first-reference order. Slot `K+B+1` is the script completion `result_slot`, followed by user top-level locals.
- **Single-pass sparse resolution:** During compilation, `compile_with(source, env_names)` checks `env_names` only when an identifier is not found in lexical scopes. On first reference (at top level OR inside any nested function), `Compiler.use_host_binding` appends the name to `used_bindings` and assigns a sentinel entry slot `HOST_SLOT_BASE + bi` (`HOST_SLOT_BASE = 32768u16`). Every top-level `OP_GET_LOCAL` / `OP_SET_LOCAL` offset is recorded in `entry_local_ops` (shifted by `+3` if `OP_PUSH_RECOVER` is inserted before it). At the end of `compile_with`, if `B > 0`, `remap_entry_slot` shifts non-import locals above `K` by `+B` and maps sentinel slots `32768 + bi` to `K + 1 + bi` across `entry_local_ops` and direct-child `CaptureDesc` entries. When `B == 0`, zero remap work runs.
- **Static inspection & zero authorization on `Program`:** `Program` exposes `imports: Vec<ImportSpec>` (`{ dependency, local }`) and `bindings: Vec<str>`. A compiled `Program` carries no host handles, tokens, or authorization state — every `Vm.run_with(prog, bindings)` validates required dependencies and bindings fresh before executing any bytecode.
- **Read-only & lexical rules:** Both imports and automatic host bindings have `readonly: true`. Reassignment (`user = {}`, `user += 1`, `mail = null`) is a compile error. Property mutation on an injected object (`article.title = "Updated"`) and nested block shadowing (`{ let user = ...; }`) are allowed. Top-level `let`/`fn`/`import` names that collide with `env_names` or earlier imports are compile errors.
- **Ordinary namespace objects:** Legacy ES-style `import { x } from "mod"`, `OP_IMPORT`, `vm.mounted`, `Vm.mount`, `KwFrom`, and `KwAs` were removed. `as` is contextual inside `parse_import`; `as` and `from` are ordinary identifiers elsewhere. `Vm.namespace(module, names)` returns an ordinary Runnable object populated with deduplicated `HostFn` values from `Vm.host_fn(module, name)`, so `mail.send(m)` and `let send = mail.send; send(m)` work identically.

### 3. Limits & Trade-Offs

- **Slot limits:** `K + B < 32,767` (to stay below `HOST_SLOT_BASE = 32768`) and `entry locals + B < 65,535` (16-bit local slot encoding). This easily supports 500+ bindings (tested at 500/5).
- **Duplicate validation and lookup:** `compile_with` sorts its copy of the declared `env_names` once with `Vec.sort` and scans adjacent names for duplicates, in O(N log N). During compilation, `env_has` finds declared names by binary search. Duplicate or empty declared names remain compile errors.
- **Run-time duplicates:** `run_with` does not scan the whole injected set for duplicates. For each required import and host binding, it searches the corresponding list from the end and uses the first match, so **the last injected value wins**. This applies separately to `Bindings.inject` and `Bindings.provide`, and also to `eval_with`, which derives its environment from the injected values and therefore allows repeated values for the same name. Only the selected values are checked for ownership. Unused entries, including entries with empty names, are ignored at run time. Lookup costs O((K + B) × N), where K is the number of imports, B the number of referenced host bindings, and N the number of supplied entries.
- **Alternative compared:** Using `std.Set` for compile-time validation and lookup produced the same stripped sizes and similar compile times (see `MEASUREMENTS.md` section 12), so sorting was kept.
- **Intentionally unimplemented (Section 13 exclusions):** No script-to-script module graph/exports, no dynamic `import()`, no wildcard imports, no re-exports, no native opaque resources or native method dispatch, no re-entrant host callbacks, no suspension/async, no mutable host globals.

### 4. Recommendations for the Next Milestone (Native Resources)

1. **Add `Value.Native(u32)` without growing `Value`:** Keep `Value` `@derive(Copy)` (16 bytes). Store resource metadata/state in a host-owned table indexed by the `u32` handle (or per-VM resource table with explicit host-managed lifetime/release) so the VM GC stays simple and deterministic.
2. **Reuse `OP_CALL_METHOD`'s preserved `cid`:** `OP_CALL_METHOD` already carries both the compiled built-in `mid` and constant-pool `cid` for the method name. Dispatching methods on `Value.Native(id)` needs only one branch in `OP_CALL_METHOD` (and `OP_GET_PROP` for native properties) forwarding `(id, name, args)` to a `Host` hook.
3. **Pass native resources through existing `Bindings`:** Because Approach A treats injected values and imported dependencies as ordinary `Value`s in entry parameter slots, native resources will flow through `Bindings.inject`, `Bindings.provide`, read-only enforcement, sparse inspection, and snapshot closures with **zero changes** to the binding machinery.
4. **Keep execution non-reentrant:** Continue rejecting synchronous `Vm.call` from inside `Host.call` until a dedicated suspension/resumption design is specified.


---

## Host-Value Lifetime, Stale-Reference Protection, and Memory Investigation (`host-lifetime`)

### 1. Temporary Host Rooting (`linear struct Scope`) + Persistent `Handle`

- **Generic invocation scope:** `Vm.enter_scope() -> Scope` / `Vm.exit_scope(move s: Scope)` uses Blood's `linear struct` so every exit path (normal return, `?`, compile error, application failure, or terminal limit) is compiler-enforced to close the scope via `defer vm.exit_scope(move s)`. No HTTP or request semantics are baked into Runnable.
- **Root storage accounting:** `vm.scope_roots: Vec<Value>` and `vm.scope_marks: Vec<u64>` start empty (0 B idle). Each rooted heap `Value` charges `SCOPE_ROOT_COST = 16 B` to `vm.heap.mem_bytes`, refunded on `exit_scope` and re-accounted in `Vm.gc()`. Primitives cost 0 B. Ordinary script allocations inside `exec_loop` never touch `scope_roots`.
- **Automatic internal scopes:** `Vm.namespace`, `Vm.run_with`, `Vm.eval_with`, and `Host.call` open internal scopes so intermediate objects, host-callback temporaries, and resolved entry args survive `make_room()` / GC mid-operation, and returned values are rooted in the caller's outer scope.
- **Bug caught during benchmarking:** `Vm.run_entry` did not call `vm.maybe_gc()` at the end of top-level execution (unlike `Vm.call`), causing 32,768 repeated tiny invocations (`x + 1;`) to accumulate 32-byte entry closures until hitting `MemoryLimitError`. Added `vm.maybe_gc()` with the return value pushed on `vm.stack`.

### 2. Stale-Reference Protection: 16-Byte Generation-Checked `Value` vs Alternatives

We compared three approaches to prevent silent aliasing of unrelated heap objects:

| Approach | `Value` size | Heap-slot overhead | Binary delta (`.text`) | Hot-path VM cost | Safety guarantee |
|---|---:|---:|---:|---:|---|
| **Chosen: `(u32, u32)` in `Value` + parallel `Vec<u32>` slot gens + per-VM odd `gen_seed`** | **16 B (+0 B)** | **+4 B / allocated slot** (0 B idle) | **+1.3–1.5 KiB** (+0 B file on bindings host) | **0%** (`exec_loop` ignores `_g`) | Rejects collected, slot-reused, released, and cross-VM refs across all host APIs |
| Alternative A: Host-boundary wrapper enum (`HostVal { Scoped / Retained }`) | 16 B internal, **32 B** host | 0 B if slot-unversioned (still aliases on reuse!) | Larger (duplicate API surface) | 0% | Cannot detect slot reuse without slot generation counters anyway |
| Alternative B: Inline `gen: u32` inside `ArrayObj`/`ObjectObj`/`ClosureObj` + wrapper for `str` | 16 B | +4–8 B/slot (padding) + `str` wrapper | Similar | Worse cache density for `strings` | Same as chosen, more intrusive |

**Why the chosen design wins:** `Value` already has an 8-byte payload slot for `Num(f64)`, so packing `(slot: u32, gen: u32)` into `Str`, `Array`, `Object`, `Closure`, and `HostFn` adds **0 bytes** to `Value` (stays 16 B). Live slots always carry an odd generation (seeded from `vm.id`); sweeping increments live slots by `+1` (even = dead), and reuse increments by `+1` (next odd). `Vm.check_value` is enforced at every host boundary (`obj_get` now returns `Result`, plus `obj_set`, `arr_push`, `as_str`, `to_json`, `retain`, `call`, `run_with`, `eval_with`, `Host.call`), and infallible `to_str` returns `"<stale>"`.

### 3. Collection Strategy Verdict

- **Do NOT add mandatory end-of-invocation GC inside Runnable.** On tiny zero-alloc scripts (`x + 1;`), unconditional `vm.gc()` is **2.05× slower** (0.265 µs vs 0.129 µs).
- **Recommended host pattern for warm VM reuse:** Conditional collection after `exit_scope`: `if vm.memory_used() >= 65536 { vm.gc() }`. On 500 warm VMs running 100,000 allocating requests, conditional 64 KiB collection is **1.52× faster** and uses **10× less RSS** (61 MiB vs 609 MiB) than threshold-only (768 KiB), while matching/beating threshold-only on tiny scripts (+6% faster). For dense allocating pools prioritizing minimum RSS, unconditional `vm.gc()` drops 500-VM RSS to **8.0 MiB** (76× less) and runs **3.08× faster** due to L1/L2 cache locality. Both waves show **100% steady-state allocator RSS reuse**.

### 4. Binding Layout Verdict

- **Keep `Bindings` + sparse host injection (no new layout type in Runnable).** Supplying only `prog.bindings` (3 of 100) cuts per-invocation cost by **14.0×** (3.474 µs → 0.247 µs). Reusing a sparse `Bindings` buffer in place saves another 32 ns (0.215 µs). Only **63 ns/inv** remains between reusable sparse `Bindings` and zero-binding `vm.run` (0.152 µs). A separate pre-resolved layout API inside Runnable would add binary size and API surface (and risk mixing authorization state with per-invocation values) for at most ~63 ns/inv.

### 5. Immutable Compiled-Program Sharing Verdict

- **Defer to a future milestone.** Blood provides `std.sync.Shared<T>` (atomic refcount, `linear struct`), which would safely support cross-VM sharing and hot reload (old closures keep old refcounts alive until GC). However, because `Shared<T>` is linear, storing it in `Vm` would make `Vm` itself linear (requiring explicit `Vm.close(move vm)` everywhere) and require two-level `(prog_slot, local_proto)` dispatch in `exec_loop`. Current per-VM cloning costs ~5.1 KiB RSS/VM for a 1 KiB program, ~31.0 KiB RSS/VM for a 10 KiB program, and ~133.0 KiB RSS/VM for a 50 KiB program (130 MiB across 1,000 VMs). Defer until deployments actually run >100 warm VMs sharing >10 KiB programs.


### 6. Final Correctness Pass Before Merge (Blood `0.0.30`)

1. **Mandatory scopes:** Host heap constructors (`str_val`, `obj_new`, `arr_new`, `namespace`) check `vm.require_scope()?` **before allocation** so missing scopes fail predictably with 0 bytes allocated. Heap-backed results from `eval`, `eval_with`, `run`, `run_with`, `call`, `obj_get`, and `get` call `root_in_scope(val)?` and fail predictably if no scope is active; plain scalars (`Null`, `Bool`, `Num`) and `host_fn` require no scope. Extracting a child via `obj_get` or `get` independently roots it in the active `Scope`, so overwriting the parent property or releasing the `Handle` cannot invalidate it before `exit_scope`.
2. **Deterministic cross-VM protection (`HostValue`):** Replaced probabilistic per-VM `gen_seed` with a 24-byte `@derive(Copy) pub struct HostValue { priv owner: u64, priv raw: Value }` at the host boundary (`owner == 0` for scalars, `owner == vm.id` for VM-owned values). Internal script execution stays on the **16-byte `Value`** with **zero** ownership checks in `exec_loop`. Blood's borrow system has no Rust-style lifetime-parameterized `Copy` references (`Val<'vm>`), and a linear host value would break `Bindings` and multi-use; `HostValue` gives 100% deterministic 64-bit ownership, makes heap references unforgeable by hosts, preserves the full 31-bit live generation space, and adds **+0 B** stripped binary size (-272 B `.text` on plain host, +440 B `.text` on bindings host).
3. **Generation exhaustion & slot retirement:** Verified on Blood `0.0.30` that `u32` overflow **traps** (`blood trap: integer_overflow`) in both `--dev` and `--release`. Removed random initial seeds so every slot starts at `gen = 1u32` (2,147,483,647 live generations). On sweep, any slot with `gen >= MAX_LIVE_GEN` (`4294967293u32` / `0xFFFFFFFD`) is set to `RETIRED_GEN` (`0xFFFFFFFE`) and permanently omitted from `free_*`, eliminating overflow traps and generation reuse.
4. **Source-review fixes:** Fixed `root_in_scope()` double charging when pushing a root triggered `vm.gc()` (which already recomputes `scope_roots.len() * SCOPE_ROOT_COST`); verified exact accounting on both success and `MemoryLimit` failure. Changed `exit_scope()` to `assert` owner and LIFO depth so wrong-VM or out-of-order closure traps immediately instead of silently stranding roots. (Superseded by the scope-hardening follow-up below: misuse now poisons the VM instead of trapping.)
5. **Host-controlled conditional collection:** Added `Vm.gc_if_grown(headroom_bytes: u64) -> bool`, tracking `vm.live_after_gc` so conditional collection (e.g. `vm.gc_if_grown(65536)`) triggers once VM-accounted memory has grown by `headroom_bytes` since the previous collection (growth includes new live data, not only garbage; the baseline is the surviving live working set), preventing thrashing when a VM retains >64 KiB of live data.
6. **Bindings & program sharing:** Documented that hosts should supply only referenced bindings from `Program.bindings`/`Program.imports` (no second binding API). Deferred shared compiled-program storage while preserving the 1/10/50 KiB investigation results in `MEASUREMENTS.md`.

### 7. Scope Hardening Follow-up (Blood `0.0.30`)

1. **Scope misuse poisons instead of trapping:** `exit_scope` remains infallible so `defer` can always call it. On a wrong owner or out-of-order (non-LIFO) closure, the VM sets `poisoned`, clears `scope_roots` and `scope_marks`, and refunds `scope_roots.len() * 16 B`. Every later public fallible VM call, plus `fail_app`, fails with `VM poisoned by scope misuse (scope closed on the wrong VM or out of order); discard this VM`. Later `exit_scope` calls on a poisoned VM are no-ops, so `defer` cleanup of cleared scopes is harmless. The state is consistent (empty scope stack) and execution never continues with invalid scope state. Wrong-owner limitation: the VM that opened the scope cannot be reached from the VM it was closed on, so it is not poisoned; it keeps that scope open, which keeps its roots protected (a leak until the VM is dropped, not a dangling reference). Hosts should discard both VMs. Alternatives considered: returning an error from `exit_scope` (incompatible with `defer`, and an error raised during unwinding is hidden by the original failure), and making misuse impossible statically (Blood has no lifetime syntax to tie a `Scope` to its VM, and linearity alone does not prevent passing it to another VM or closing out of order).
2. **Execution requires an active scope:** `eval`, `eval_with`, `run`, `run_with`, and `call` call `require_scope()` before compiling, loading, or executing, so a missing scope fails before any script code or host side effect. Previously only a heap-backed result failed, after execution. The check is one length comparison per entry call; measured overhead is within noise (see `MEASUREMENTS.md` §16). Plain scalars and `host_fn` still need no scope.
3. **Temporary root growth:** kept the 16 B roots with no deduplication. README documents short-lived nested scopes for hosts processing many results.
4. **`gc_if_grown` wording:** documented that it measures accounted-memory growth since the previous collection, not known garbage.

## Native Resources (`native-resources` off `30cf637`)

- **Single opaque VM variant:** `Value.Native(slot: u32, gen: u32)` fits inside the existing 16-byte `Value` and 24-byte `HostValue` with zero layout growth. Each slot is stored in `Heap.natives: Vec<NativeSlot>` (`kind: u16, flags: u16, host_id: u64`, 16 B) + `native_gens: Vec<u32>` (4 B) with `NATIVE_SLOT_COST = 24`.
- **Simple, default-compatible host API:** `Host` adds `native_get(resource: NativeRef, key: str, mut vm: Vm)`, `native_set(resource: NativeRef, key: str, val: HostValue, mut vm: Vm)`, and `native_call(call: NativeCall, mut vm: Vm)` with default implementations that fail cleanly with `EsError.Runtime`. Existing hosts require no changes.
- **Explicit deterministic lifetimes:** `Vm.native_val(kind, id)` requires an active `Scope`. `Vm.native_revoke(v)` is idempotent, ignores dead generations and reused slots, frees the slot (retiring it permanently at `MAX_LIVE_GEN` = `0xFFFFFFFD`), refunds `NATIVE_SLOT_COST`, and wins over retained `Handle`s, closures, aliases, and nested views. `Vm.get(h)` rejects handles whose target was revoked while `Vm.release(h)` still succeeds. GC ignores dead generations during marking so stale references can never keep a replacement slot alive.
- **Strict operation rules:** Dot property reads/writes and string-only index reads/writes dispatch to `native_get` / `native_set` (non-string indices fail without implicit conversion). Method calls dispatch to `native_call` before built-in/collection methods by original name, rechecking receiver liveness after argument evaluation so closing a resource during argument evaluation cannot reach the host. Compound updates (`+=`, etc.) evaluate receiver/key once and perform get-then-set. `==`/`!=` compare slot+generation identity, `type(x)` returns `"native"`, string conversion returns `"<native>"`, and `JSON.stringify` fails cleanly (both top-level and nested). Recoverable `EsError.AppFail` works with `else`; stale resources, permission denials, and limits are terminal.
- **Top-level `return`:** Already supported in `runnable/compiler.blood`, so the brief's `return { ... };` script contract works verbatim without compiler changes.
- **Deferred:** Script callbacks from native methods, suspension/async calls, native iteration (`for (x in res)`), and host-backed memory accounting inside `Limits.max_memory_bytes`.

## Native Resources Final Review (native-resources)

- **Retained handles:** unchanged. Vm.get(h) fails for a revoked resource; Vm.release(h) still succeeds. Covered by an explicit test that also reuses the slot.
- **Nested views:** kept handle-based caching. Documented that separately registered child slots are independent of parent revocation and need their own revocation; tested with an escaped response.headers view after early response revocation.
- **Native arguments and assigned values:** the VM rejects revoked native values before host dispatch, in stack_host_args() (host function and native method arguments) and call_native_set() (assigned values). Terminal stale native resource. Only direct values are checked; natives nested in containers are left to the host via native_info.
- **Method extraction:** detection stays in the host. Both examples now reject image.resize reads with the same diagnostic as the engine test host. No VM method registry.
- **Example safety:** images.open checks its argument count; quality, resize dimensions and HTTP status must be finite whole numbers in range before to_u64; guard byte accounting uses saturating_add.
- **Shared host state:** Blood 0.0.30 layers cannot capture mut borrows, moved layer state is read-only inside ops, and std.cell.Cell<T> requires Copy. Mutable layer state therefore needs Mutex<T> (or Atomic<T>). The examples additionally share state between the layer and the caller's cleanup defer, which requires Shared<Mutex<T>>. Examples unchanged; engine remains independent of synchronization.



## Transparent Suspension (Increment 1)

- **Explicit VM state machine over Blood continuations:** Blood `0.0.30` has no resumable algebraic continuations and `std.tasks.PoolTasks` is OS-thread-backed. Runnable's VM already keeps frames, operand stack, recovery handlers, and `CallbackIter` on the heap, so parking and resuming in place requires zero new syntax, zero new bytecode, and zero suspension-time allocations.
- **32-byte `Copy` `HostStep`:** `Host.call` and `Host.native_call` return `HostStep { Done(HostValue), Suspend(u64) }` while `native_get` and `native_set` stay synchronous. Keeping `HostOut` at 24 B and stashing `op_id` on `vm.pending_op_id` avoids `sret` regressions on the synchronous hot path.
- **Cumulative active time for `max_duration_ms`:** `pause_timer()` saves `remaining_ns` on suspend and `resume_timer()` re-arms `deadline_ns = now + remaining_ns` on resume, leaving the hot-path `check_deadline()` check unchanged while excluding suspended wait time. `call_host` checks the deadline before invoking the host (matching `call_native_method`), and if sync work inside a host call exhausts the budget right before returning `Suspend(op_id)`, the VM returns `RunStatus.Suspended(tok)` with `vm.is_timed_out() == true` so the host still receives `tok.op_id` to cancel the started operation, while `resume`/`resume_fail` immediately fails with `EsError.Timeout`.
- **Per-suspension generation in `SuspendToken`:** `exec_gen` increments on every park, resume, and cancel so an earlier token can never resume a later suspension even when the host reuses `op_id`.
- **`EsError.UnexpectedSuspend { op_id }`:** synchronous `run`/`run_with`/`eval`/`eval_with`/`call` resets the VM and returns `op_id` so a sync host can reliably cancel an external operation it already started.
- **Keep `SuspendToken` `Copy` (not `linear`):** Blood `0.0.30` linearity is transitive across `Vec` and enclosing structs, which would infect multi-VM host scheduler tables. Hosts wanting compile-time linear checks in a local structured driver loop can wrap `SuspendToken` in a host-side `linear struct`.

## Native-to-Script Callbacks (Increment 2)

- **Shared internal continuation model with distinct `Done`, `Suspend`, `Call` outcomes:** `NativeCont` (32 B `@derive(Copy)`) lives on `Vm` alongside `CallbackIter`. Synchronous hosts get `cache.remember` and `db.transaction` directly inside `run_with`/`eval_with` without a trampoline loop, while callbacks can still suspend transparently across `http.get`.
- **Strict `call_script` state hygiene:** `allow_call_script` is enabled only inside `Host.call`, `Host.native_call`, and non-terminal `Host.on_callback_done`. Staging `call_script` twice, failing after staging, or returning `Done`/`Suspend` after staging clears `pending_call` immediately and fails cleanly.
- **Mandatory LIFO cleanup on `Terminal` and `Cancelled`:** `abandon_with` pops `native_conts` innermost-first, sets `allow_call_script = false`, and runs every registered `on_callback_done` exactly once; errors or attempts to `Suspend`/`Call` during terminal/cancel unwinding are ignored and never stop outer cleanup or restart script execution.
- **Ownership contract & pre-registration depth check:** `vm.call_script` checks `vm.frames.len() + vm.native_conts.len() + needed > vm.limits.max_call_depth` (`needed = 2` for `Closure`, `1` for `HostFn`) and validates callability before staging; `start_pending_call` pushes `NativeCont` before any fallible step. Before `call_script` returns `Ok(HostStep.Call)` (or if the host returns `Done`/`Suspend`/error instead), the host owns `cont_id` and cleans up with `errdefer`. Once `HostStep.Call` is returned, the VM owns `cont_id` and guarantees `Host.on_callback_done` runs exactly once.
- **GC rooting of callback outcomes:** `call_on_callback_done` pushes `outcome`'s raw `Value` onto `vm.stack` for the duration of `Host.on_callback_done` (0 extra bytes on `Vm`, zero memory-budget failure risk) so explicit `vm.gc()` or GC stress inside the hook cannot collect freshly allocated return values or structured error objects.
- **Iterative nested `HostFn` callbacks & LIFO unwinding:** `start_pending_call` loops iteratively (zero Blood recursion) and unwinds all `NativeCont`s pushed during the call in strict LIFO order, propagating every intermediate `Ok`/`AppFail` outcome to its enclosing continuation (and `raise_failure` drains any remaining same-depth `NativeCont`s when `on_callback_done` recovers from `AppFail`). `run_host_iter` defers `truncate_stack(arg_start)` past `HOST_CALL` so stack-staged callbacks from collection host-function callbacks stay intact, and `park_after_pending_call` selects `SITE_NATIVE_CONT` vs `SITE_HOST_ITER`/`SITE_FRAME` accurately when `on_callback_done` suspends. `HostFn` targets are retained (~464 B `.text`, 0 B stripped) to keep callbacks transparent.
- **Unified `PendingState` + stack staging (Part C):** `Vm` merges `PendingSuspend` (32 B) and `PendingCall` (48 B + heap `Vec`) into one 32 B `@derive(Copy)` `PendingState` enum and stages callback `[callee, args...]` on `vm.stack`, cutting `size_of<Vm>()` from 960 B to **904 B** (-56 B/VM, +24 B over Increment 1) and shrinking `host_full` by -4.0 KiB stripped. Sync-only hosts still pay +8.0 KiB stripped because Blood's `Host` service dispatch is indirect, so LLVM LTO strips `Vm.call_script` but cannot prove `Host.call` never returns `HostStep.Call`; recovering that 8 KiB would require duplicating the interpreter or adding build flags, so we accept it.


## Phase 1 — Lifecycle Contract & Hardening Fixes

- **Poisoned suspended VM cleanup (`Vm.cancel`):** `Vm.exit_scope` remains pure (no `Host` capability required), while `Vm.cancel(token)` is explicitly permitted on a poisoned VM strictly as a cleanup path. It unwinds outstanding `native_conts` in strict LIFO order with `CallbackOutcome.Terminal`, prevents script re-entry, clears suspension state, and leaves `vm.poisoned = true` so the VM remains permanently unusable for ordinary execution.
- **Pre-mutation validation on `resume` / `resume_fail`:** Both `Vm.resume` and `Vm.resume_fail` validate the `SuspendToken` *and* the supplied `HostValue` (VM ownership, liveness, and native revocation) before clearing `vm.pending`, incrementing `vm.exec_gen`, or arming `errdefer vm.abandon()`. Rejected arguments leave the legitimate suspension intact and usable.
- **`Vm.set_limits` contract:** `Vm.set_limits` returns `fails { EsError }` and is allowed only on an idle, healthy VM (not poisoned, not suspended, not inside a host call). Lowering `max_memory_bytes` triggers collection if needed and fails with `EsError.MemoryLimit` if live accounted usage still exceeds the requested cap, leaving previous limits intact.
- **Uniform memory charging (`retain`, `obj_set`, `arr_push`):** All three host APIs follow the `make_room`-before-charge allocation policy while keeping their arguments GC-rooted on the VM stack across any triggered collection, with exact rollback on `MemoryLimit`.
- **Fuzzer CLI (`fuzz/main.blood`):** Supports `--cases N`, `--seed S`, `--corpus PATH`, `--gc-stress`, `replay SEED`, and positional `[CASES [FIRST_SEED [CORPUS]]]`, rejects unknown or invalid arguments with exit code 2, and prints the effective case count, seed range, corpus path, and GC stress flag on startup.
- **Process-memory multipliers:** Observed RSS-to-accounted-memory ratios (1.28×–7.38× across measured workloads) are documented strictly as workload-specific measurements, not guaranteed upper bounds.

## Lifecycle Verification — Fast Path for Host Memory Charging

- **Fast path (`Vm.retain`, `Vm.obj_set`, `Vm.arr_push`):** The initial fix 4 always rooted arguments, and `Vm.obj_set` looked up the key twice, slowing isolated `chain_obj_alloc_5k` by 13.93% (`--release`) and 11.77% (`--opt z --lto full`). The common path now performs a single heap operation with no stack rooting and a single key lookup.
- **Slow path:** Only when the initial charge fails with `MemoryLimit` (before any mutation), or forced GC is enabled, are the arguments rooted on the VM stack while the VM collects and retries. `Heap.obj_try_set` returns the moved key on a failed charge so it can be reused, and `Heap.obj_set` shares that implementation. If memory is still insufficient, the operation fails with `MemoryLimit` without changing the object, array, or retained handles, and the temporary stack roots are removed.
- **GC policy:** These three APIs retain the existing `make_room` policy: collect when the charge would exceed the memory cap, when usage is already above the cap, or when forced GC is enabled. Periodic collection at `gc_at` remains the responsibility of `Vm.maybe_gc`.
- Under forced GC, `Vm.obj_set` now also collects when overwriting an existing property; without forced GC, overwriting an existing property still does not charge memory or trigger collection.
