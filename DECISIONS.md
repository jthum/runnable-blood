# Runnable 02 — Design Decisions, Deviations & Checkpoint Mapping

This document records the concrete implementation decisions made on branch `lang-02`, where they settle open questions from *Runnable · 02 · Language foundations*, and the mapping from every checkpoint item to its automated test.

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

- **Decision:** **Keep in-VM `CallbackIter`** for all 7 array HOFs (`filter`, `map`, `flatMap`, `find`, `some`, `every`, `reduce`) when given a script closure. It is **faster** on callback-heavy workloads, costs only 1 ELF page (+4 KiB, while total binary is still 16.4 KiB smaller than baseline), cleanly unwinds on `else` failure, roots all live state in `Vm.gc`, and prepares the VM for future suspension without implementing suspension yet. (Rare `HostFn` callbacks fall back to the existing native loop; `sort` keeps its merge-sort loop.)

### 1.6 Pipeline operator `->`
- Provisional spelling `->` retained from the brief.
- Lowers `lhs -> f(a, b)` directly via `OP_SWAP` + `OP_CALL` (evaluating `lhs` once as the first argument to `f`), with zero runtime pipeline object.

### 1.7 Single-pass compiler rewrite & ES-compat removal
- Rewrote `lexer.blood`, `bytecode.blood`, and `compiler.blood` from scratch; removed `Undefined`, `Empty`, `CellObj`/open-upvalue machinery, `var`/`const`, `===`/`!==`, single-quoted strings, `try/catch/finally`, and hoisting/TDZ. Net Stage 1 diff removed >2,200 lines.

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
| Hardening | Step/memory/time/nesting/call-depth limits, `set_limits`, `set_root`, `retain`/`release` handles, GC pressure | `hardening: limits, set_limits, set_root, handles, nesting depth, GC pressure` | — |
