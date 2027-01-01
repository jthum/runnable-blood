# Runnable (in Blood)

A small, fast, predictable, sandboxed scripting language implemented in Blood — designed for embedding in hosts such as Turin harnesses, Runway routes, and CMS rules.

> **Branch `lang-02`** implements **Runnable 02** (Language Foundations) with zero backward compatibility with ECMAScript or Runnable 01. See [`DECISIONS.md`](DECISIONS.md), [`MEASUREMENTS.md`](MEASUREMENTS.md), and [`GAPS.md`](GAPS.md).
>
> *Note for Runway:* Existing Runway site scripts still use Runnable 01 / ES syntax and have not been touched in this branch; see [`GAPS.md`](GAPS.md) for the migration checklist.

## Language overview (Runnable 02)

- **Values:** `number` (IEEE-754 f64), `bool`, `string` (double-quoted only, with `${expr}` interpolation and `\${` escape), `null`, arrays `[...]`, objects `{ a, b: 1, ...other }`, and functions/closures. No `undefined`, no `var`/`const`, no `===`/`!==`.
- **Bindings & scope:** `let` only, block-scoped, declaration before use everywhere (for both variables and functions). No hoisting, no TDZ, no forward references, no mutual recursion. Named `fn` declarations support direct self-recursion.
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
- **Control flow & `match`:** `if / else`, `while`, `for (x in items)`, `break`, `continue`, and expression-form `match (v) { "gold" => 20, _ => 0 }`.
- **Expected failures & `else` recovery:**
  - Raise expected failures with `fail "reason"` (statement or expression position, e.g. `x ?? fail "missing"`).
  - Recover with lowest-precedence `else`:
    - `expr else fallback`
    - `expr else { return ...; }` (recovery block must exit via `return` or `fail`)
    - `expr else (err) { return ...; }`
  - Success path has zero per-call error checks; runtime errors, permission denials, and sandbox limits are **terminal** and never caught by `else`.

## Architecture

- **Single-pass lexer & Pratt compiler** (`runnable/lexer.blood`, `runnable/compiler.blood`, `runnable/bytecode.blood`): resolves locals, captures, and direct self-recursion in one pass with no AST or hoisting pass.
- **Compact stack VM & mark-sweep GC** (`runnable/vm.blood`, `runnable/value.blood`, `runnable/host.blood`): value-capture closures (no open upvalues / `CellObj`), step/memory/deadline/call-depth limits, host `retain`/`release` handles, and in-VM `CallbackIter` state-machine execution for array HOFs (`filter`, `map`, `flatMap`, `find`, `some`, `every`, `reduce`) with zero native `exec_loop` re-entry.

## Building & running

Requires **Blood `0.0.28`**.

```bash
# Unit tests (8 suites covering Sections 6, 11, 14, callbacks, probes, hardening)
cd runnable && blood test

# Conformance suite (30 .rn cases)
cd conformance_runner && blood build --release && ./runnable_conformance ../conformance

# CLI
cd cli && blood build --release --opt z --lto full --strip-blame

# Benchmarks (kept outside shipped binary)
cd benches && blood build --release && ./runnable_benches order 1000 && ./runnable_benches objects 1000

# Fuzzer
cd fuzz && blood build --release && ./runnable_fuzz 10000 1 corpus.txt
```
