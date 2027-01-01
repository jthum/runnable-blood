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

## 3. Runway Migration Notes (Not Touched in This Branch)

Existing Runway site scripts were **not** modified. When migrating Runway to Runnable 02, update scripts for:
1. `const` / `var` → `let`
2. `===` / `!==` → `==` / `!=`
3. Single-quoted strings `'...'` and template backticks `\`...\`` → double-quoted strings `"..."` with `${...}`
4. `function f(x) { ... }` and `(x) => ...` → `fn f(x) { ... }` and `fn (x) => ...`
5. `for (let x of xs)` → `for (x in xs)`
6. `try { ... } catch (e) { ... }` / `throw` → `expr else (e) { ... }` / `fail`
7. `undefined` checks → `null` / `?.` / `??`
8. Reorder any hoisted helper functions so they are declared before use.
