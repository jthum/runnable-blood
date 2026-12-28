# blood-es

A lean, pure-Blood bytecode compiler and sandboxed VM for a synchronous, strict ECMAScript subset — built for CMS plugins and agentic harness scripts with zero C/C++ dependencies.

## Design Goals
- **One clean way to do things:** modern, readable ES subset without legacy JS baggage (`var`, `this`, `class`, `new`, prototypes, `==`, `eval`, `RegExp`, `async`/`await`).
- **Tiny footprint:** single-pass Pratt bytecode compiler (`clox`-style, zero AST structs), flat arena heap with compact mark-sweep GC and freelist slot reuse.
- **Capability-based sandboxing:** deny-by-default imports, per-execution instruction budget, exact byte-level memory cap, call-depth cap, and optional wall-clock timeout.

## Supported Subset (v0.3.0)
- **Bindings & scoping:** block-scoped `const` and `let`, object/array destructuring with aliases and defaults (`const { email, tier: t = "standard" } = cust`, `const [a, b = 0] = xs`).
- **Functions & closures:** `function` declarations/expressions, arrow functions (`x => expr`, `(a, b = 1) => { ... }`), default parameters, mutable captured upvalues, recursion.
- **Data & literals:** plain objects `{ a: 1, b }` (shorthand & spread `{ ...a, vip: true }`), arrays `[1, ...xs, 2]`, template literals with `${...}` interpolation.
- **Control flow & operators:** `if`/`else`, `while`, `for (const x of list)`, `break`, `continue`, `return`, `try`/`catch`/`throw`, `?.`, `??`, `typeof`, ternary `?:`, `===`, `!==`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*`, `/`, `%`, `!`, `&&`, `||`, `=`, `+=`, `-=`, `*=`, `/=`.
- **Modules:** `import { a, b as c } from "mod"`, `export const/let/function`, `export { a }` — supporting mounted host modules, pre-registered scripts (`vm.add_script`), and lazy on-demand loaders (`eval_with_loader` / `run_program_with_loader`) with export caching and circular-import detection.
- **Built-ins:**
  - `Array`: `Array.isArray`, `.filter`, `.map`, `.flatMap`, `.find`, `.reduce`, `.some`, `.every`, `.includes`, `.slice`, `.sort`, `.join`, `.push`, `.length`
  - `String`: `.trim`, `.split`, `.slice`, `.replace`, `.toLowerCase`, `.toUpperCase`, `.includes`, `.startsWith`, `.endsWith`, `.length`
  - `Object`: `Object.keys`, `Object.values`, `Object.entries`
  - `Math`: `Math.floor`, `Math.ceil`, `Math.round`, `Math.min`, `Math.max`, `Math.abs`
  - `JSON`: `JSON.parse`, `JSON.stringify`

## Sandbox Guarantees
- **Deny-by-default modules:** scripts have zero filesystem, network, or OS access unless explicitly mounted via `vm.mount(module, symbols)` or returned by a script loader.
- **Resource limits (`Limits`):**
  - `max_steps`: aborts infinite loops (`EsError.StepLimit`)
  - `max_memory_bytes`: exact arena byte accounting with automatic mark-sweep GC (`EsError.MemoryLimit`)
  - `max_call_depth`: blocks runaway recursion (`EsError.CallDepthLimit`)
  - `max_duration_ms`: optional wall-clock timeout checked every 1,024 steps (`EsError.Timeout`)
- **Uncatchable sandbox errors:** JS `try`/`catch` cannot catch limit or timeout errors.
- **Multi-frame stack traces:** runtime errors and uncaught throws include function names and line numbers from RLE-compressed chunk line tables.

## Host API Quickstart
```blood
let vm = Vm.new(Limits.default())
vm.mount("hooks", ["on"])
vm.mount("mail", ["send"])

let hooks: Map<str, Value> = Map.new()
let _ = vm.eval_with(script) { mod_name, fn_name, args, mut v =>
    if mod_name == "hooks" && fn_name == "on" {
        hooks.insert(v.as_str(args[0])?, args[1])
    }
    Value.Undefined
}?

// Compile once, run across isolated VMs:
let prog = compile(source)?
let _ = vm1.run_program(prog)?
let _ = vm2.run_program(prog)?

// Lazy on-demand module loader:
let _ = vm.eval_with_loader(
    entry_src,
    { path => lookup_script(path) },
    { mod_name, fn_name, args, mut v => Value.Undefined },
)?
```

## Measured Benchmarks (Blood `0.0.25`, Linux x86_64, Clang `19.1.7`)
Measured on the `order.created` VIP digital-download hook (`main.blood`):

| Metric | `--release --opt z --lto full` (stripped) | `--release` (stripped) |
|---|---:|---:|
| Bare Blood baseline binary | 80,200 B (78.32 KiB) | 178,504 B (174.32 KiB) |
| `blood-es` binary (VM + demo + bench) | **362,824 B (354.32 KiB)** | **575,816 B (562.32 KiB)** |
| Binary size delta vs baseline | **+282,624 B (+276.00 KiB)** | **+397,312 B (+388.00 KiB)** |
| Peak RSS (`order.created` demo) | **2,308 KiB** (baseline: 1,348 KiB) | — |
| VM tracked heap (`order.created` demo) | **2,997 B** (113 bytecode steps) | — |
| Cold compile + eval + hook call (1,000-iter avg) | **11.10 µs** | **8.28 µs** |
| Warm hook call, compiled once (1,000-iter avg) | **2.18 µs** | **1.57 µs** |
| Long-lived GC stress test | 10,000 hook calls under **64 KiB** cap | passes |

## Commands
```sh
blood check
blood test
blood build --release --opt z --lto full -o blood-es && strip blood-es
./blood-es          # run order.created hook demo
./blood-es --bench  # run 1,000 cold + 1,000 warm iterations
```
