# blood-es

A lean, pure-Blood bytecode compiler and sandboxed VM for a synchronous, strict ECMAScript subset — built for CMS plugins and agentic harness scripts with zero C/C++ dependencies.

## Design Goals
- **One clean way to do things:** modern, readable ES subset without legacy JS baggage (`var`, `this`, `class`, `new`, prototypes, `==`, `eval`, `RegExp`, `async`/`await`).
- **Tiny footprint:** single-pass Pratt bytecode compiler (`clox`-style, zero AST structs), flat arena heap with compact mark-sweep GC and freelist slot reuse.
- **Capability-based sandboxing:** no ambient authority, deny-by-default imports with host import hooks, per-execution instruction budget, byte-level memory cap, call-depth and nesting caps, and optional wall-clock timeout.

## Supported Subset (v0.3.0)
- **Bindings & scoping:** block-scoped `const` and `let`, object/array destructuring with aliases and defaults (`const { email, tier: t = "standard" } = cust`, `const [a, b = 0] = xs`).
- **Functions & closures:** `function` declarations/expressions, arrow functions (`x => expr`, `(a, b = 1) => { ... }`), default parameters, mutable captured upvalues, recursion.
- **Data & literals:** plain objects `{ a: 1, b }` (shorthand & spread `{ ...a, vip: true }`), arrays `[1, ...xs, 2]`, template literals with `${...}` interpolation.
- **Control flow & operators:** `if`/`else`, `while`, `for (const x of list)`, `break`, `continue`, `return`, `try`/`catch`/`throw`, `?.`, `??`, `typeof`, ternary `?:`, `===`, `!==`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*`, `/`, `%`, `!`, `&&`, `||`, `=`, `+=`, `-=`, `*=`, `/=`.
- **Modules:** top-level `import { a, b as c } from "mod"` with optional ES import attributes (`with { key: "value" }`), `export const/let/function`, `export { a }` — supporting mounted host modules, pre-registered scripts (`vm.add_script`), and host import hooks (`eval_with_imports` / `run_program_with_imports`) with per-instance caching and circular-import detection.
- **Built-ins:**
  - `Array`: `Array.isArray`, `.filter`, `.map`, `.flatMap`, `.find`, `.reduce`, `.some`, `.every`, `.includes`, `.slice`, `.sort`, `.join`, `.push`, `.length`
  - `String`: `.trim`, `.split`, `.slice`, `.replace`, `.toLowerCase`, `.toUpperCase`, `.includes`, `.startsWith`, `.endsWith`, `.length`
  - `Object`: `Object.keys`, `Object.values`, `Object.entries`
  - `Math`: `Math.floor`, `Math.ceil`, `Math.round`, `Math.min`, `Math.max`, `Math.abs`
  - `JSON`: `JSON.parse`, `JSON.stringify`

## Security Model
- **No ambient authority:** scripts have no filesystem, network, process, environment, clock, or `eval` access. The only globals are `JSON`, `Object`, `Array`, and `Math`. Everything else must be mounted by the host with `vm.mount(module, symbols)` or supplied through an import hook.
- **Build-time capability bound:** `blood_es/package.blood` declares `caps: [.Clock]`, and embedding packages grant the same in their `Dep`. Blood checks this for downloaded dependencies. For a local workspace path, Blood bounds what the package can `provide` but not access passed in by a caller, so the `needs { std.sys.Clock }` signatures are what show it there.
- **Strict import default (behavior change):** without a custom hook, only the entry script may import mounted capabilities. A script it imports gets none, and trying raises `EsError.ImportDenied`. Imported scripts can still import other registered scripts, which run under the same restriction. For trusted code where every script should see every capability, pass `permissive_imports`. `eval_with_loader` and `run_program_with_loader` are replaced by the `*_with_imports` entry points.
- **Resource limits (`Limits`):**
  - `max_steps`: aborts infinite loops (`EsError.StepLimit`). `sort` comparisons also count.
  - `max_memory_bytes`: arena byte accounting with automatic mark-sweep GC (`EsError.MemoryLimit`)
  - `max_call_depth`: blocks runaway recursion and long import chains (`EsError.CallDepthLimit`)
  - `max_duration_ms`: optional wall-clock timeout checked every 1,024 steps (`EsError.Timeout`). Set it when untrusted scripts get a large memory or step budget, because most built-in work on large values counts as one step.
- **Bounded nesting:** the compiler rejects nesting beyond `MAX_NESTING` (256 active statement and expression levels, roughly 250 parentheses or 85 nested function expressions) with a `SyntaxError`. String conversion and `JSON` stop at 64 levels and cap their output; cyclic arrays stringify as in ES.
- **Uncatchable sandbox errors:** JS `try`/`catch` cannot catch limit, timeout, or import errors.
- **Isolation between VMs:** each `Vm` has its own heap, even when sharing a compiled `Program`.
- **Multi-frame stack traces:** runtime errors and uncaught throws include function names and line numbers.

**Maturity:** blood-es has had one fuzzing pass (see `fuzz/`) and a set of adversarial tests. It is not battle-tested like Luau, which has faced years of attackers. Compile time and compiled bytecode are not charged against `Limits`, so cap source size in the host, and keep `max_call_depth` modest because callbacks and imports use the native stack. For hostile third-party code, consider process-level isolation as well.

## Host API Quickstart
The handler receives `(caller, module, function, args, vm)`. `caller` is the id of the module instance whose code made the call.

```blood
let vm = Vm.new(Limits.default())
vm.mount("hooks", ["on"])
vm.mount("mail", ["send"])

let hooks: Map<str, Value> = Map.new()
let _ = vm.eval_with(script) { _caller, mod_name, fn_name, args, mut v =>
    if mod_name == "hooks" && fn_name == "on" {
        hooks.insert(v.as_str(args[0])?, args[1])
    }
    Value.Undefined
}?

// Compile once, run across isolated VMs:
let prog = compile(source)?
let _ = vm1.run_program(prog)?
let _ = vm2.run_program(prog)?

// Lazy on-demand loading under the strict default:
let _ = vm.eval_with_imports(
    entry_src,
    { req => strict_imports(req).with_source(lookup_script(req.specifier)) },
    { _caller, _module, _fn, _args, mut _v => Value.Undefined },
)?
```

## Scoped Permissions Through Import Hooks
blood-es supplies the mechanism and the host owns the policy.

- Every `import` statement, including one for an already cached module, goes to the hook as an `Import` with `importer`, `specifier`, `attrs`, `from_root`, and `is_mounted`.
- The hook answers `Resolved.Capability(module)`, `Resolved.Script { id, source }`, or `Resolved.Deny(reason)`. Without `source`, the script registered under the specifier is used.
- Instances are cached by the host-chosen `id`, so the same source can run as separate instances. The entry script's id defaults to `"main"` and is set with `vm.set_root(id)`.
- Passing a function value to another module delegates that function, by design. `caller` then names the module invoking it.

A policy where a child can only receive a subset of its parent's grants. For `import { report } from "./report.js" with { allow: "db" }`:

```blood
// Instance ids carry their grants first, e.g. "db|./report.js".
pub fn scoped(req: Import) -> Resolved {
    let held = req.importer.split("|")[0].split(",")
    if req.is_mounted {
        if held.contains(req.specifier) { return Resolved.Capability(req.specifier.clone()) }
        return Resolved.Deny("not granted: ${req.specifier}")
    }
    let wanted = (req.attr("allow") ?? "").split(",")
    let kept: Vec<str> = []
    for i in 0..held.len() {
        if held[i] != "" && wanted.contains(held[i]) { kept.push(held[i].clone()) }
    }
    Resolved.Script { id: "${std.text.join(kept, ",")}|${req.specifier}" }
}

// vm.set_root("db,git|harness")
// vm.eval_with_imports(src, scoped, handler)?
```

The hook and the handler are separate closures, so in Blood one cannot read state the other mutates. Putting grants in the id avoids that. A table-based version is in `blood_es/tests.blood`.

## Workspace Layout
`blood-es` is a Blood workspace. The library is separate from the command-line runner, the demo, and the benchmarks, so embedding `blood_es` never pulls in demo or benchmark code.

```
workspace.blood              workspace members: blood_es, cli, examples/*, benches, fuzz
blood_es/                    the library (no entry point)
  bytecode.blood             bytecode format and chunks
  lexer.blood                lexer
  compiler.blood             single-pass Pratt compiler
  value.blood                values and arena heap / GC
  imports.blood              import hook types and built-in policies
  vm.blood                   VM, built-ins, modules, limits
  tests.blood                test suite (29 tests)
cli/                         blood-es: run one script from a file or stdin
examples/order_created/      order.created hook demo with mounted host modules
benches/                     external benchmark harness (order, loop, objects, closures)
fuzz/                        external fuzzer and its seed corpus
```

## Commands
```sh
# Typecheck and test (from the workspace root, or inside blood_es/)
blood check
blood test                   # executed=29 passed=29 failed=0 refused=0

# CLI: run a script file, or pipe a script on stdin
blood build blood_es_cli.main --release -o blood-es
./blood-es script.js
echo 'const xs = [1, 2, 3]
xs.filter(x => x > 1).length' | ./blood-es
# prints: 2

# order.created demo (mounts the "hooks" and "mail" host modules)
blood build order_created.main --release -o order-created && ./order-created
#   sent_count=1
#   payload={"to":"ada@example.com","subject":"Your 2 downloads are ready","body":"Items: Blood Pocket Guide, VM Design Notes"}
#   steps=111 mem_bytes=2997

# Benchmarks (1,000 iterations per workload; prints total_ns and a result checksum)
blood build blood_es_benches.main --release -o blood-es-benches
./blood-es-benches                 # all workloads
./blood-es-benches order           # one of: order, loop, objects, closures

# Fuzzing: optional case count and first seed; 'replay SEED' prints and reruns one case
blood build blood_es_fuzz.main --release -o blood-es-fuzz && ./blood-es-fuzz 50000

# Smallest binaries
blood build blood_es_cli.main --release --opt z --lto full -o blood-es && strip blood-es
```

## Measured Benchmarks (Blood `0.0.25`, Linux x86_64, Clang `19.1.7`)

### Cost of sandbox hardening and import hooks
"Before" is commit `182e9b0`; "after" adds the import hooks, caller ids, and hardening. Runs were interleaved, each profile pinned to its own core, and the figures are the median of 5 runs of 1,000 iterations, per iteration. Checksums are identical.

| Workload | `opt z` before | `opt z` after | change | `release` before | `release` after | change |
|---|---:|---:|---:|---:|---:|---:|
| order cold | 9.82 µs | 10.80 µs | +10.0% | 7.36 µs | 8.12 µs | +10.3% |
| order warm | 2.11 µs | 2.13 µs | +1.1% | 1.46 µs | 1.59 µs | +9.2% |
| loop cold | 5,117.3 µs | 5,006.2 µs | −2.2% | 3,930.6 µs | 4,070.6 µs | +3.6% |
| loop warm | 5,067.6 µs | 4,999.0 µs | −1.4% | 3,971.6 µs | 4,081.9 µs | +2.8% |
| objects cold | 364.1 µs | 375.9 µs | +3.2% | 291.0 µs | 305.3 µs | +4.9% |
| objects warm | 348.1 µs | 358.8 µs | +3.1% | 280.0 µs | 294.5 µs | +5.2% |
| closures cold | 1,807.9 µs | 1,791.5 µs | −0.9% | 1,354.5 µs | 1,416.2 µs | +4.6% |
| closures warm | 1,792.1 µs | 1,766.9 µs | −1.4% | 1,376.6 µs | 1,393.5 µs | +1.2% |

The stripped `opt z` CLI is 362,904 B both before and after, because of page alignment; its `.text` section grew from 348,439 B to 352,245 B (+3,806 B). The `order_created` demo now takes 111 steps instead of 113, since each import statement is one instruction. The library sources are 4,806 lines (+361). The fuzz pass ran 4,000,000 cases with no crashes or hangs.

### Earlier optimization pass
"Before" is the cleaned workspace layout before the optimization pass; "after" is commit `182e9b0`. Both were measured back to back with the same harness. Latency is the median of 5 runs of 1,000 iterations, pinned to one core, reported per iteration. Binaries are stripped.

### Latency per iteration
| Workload | `opt z` before | `opt z` after | change | `release` before | `release` after | change |
|---|---:|---:|---:|---:|---:|---:|
| order.created cold (compile + run + hook call) | 10.88 µs | 9.98 µs | −8.2% | 8.37 µs | 7.41 µs | −11.4% |
| order.created warm (hook call) | 2.14 µs | 2.09 µs | −2.0% | 1.53 µs | 1.46 µs | −4.7% |
| loop cold (prime sieve + Fibonacci loop) | 5,008.8 µs | 5,149.7 µs | +2.8% | 3,927.2 µs | 3,997.6 µs | +1.8% |
| loop warm | 5,096.2 µs | 5,099.6 µs | +0.1% | 3,922.3 µs | 3,957.4 µs | +0.9% |
| objects cold (200 objects, filter/map/spread/reduce, JSON) | 369.8 µs | 364.2 µs | −1.5% | 295.5 µs | 291.2 µs | −1.5% |
| objects warm | 353.5 µs | 348.9 µs | −1.3% | 285.9 µs | 279.3 µs | −2.3% |
| closures cold (fib(18), captured counters, recursion, object tree) | 1,750.2 µs | 1,806.5 µs | +3.2% | 1,347.7 µs | 1,343.0 µs | −0.3% |
| closures warm | 1,738.4 µs | 1,795.0 µs | +3.3% | 1,358.6 µs | 1,366.4 µs | +0.6% |

The `order.created` hook and the object workload got faster. The loop workload is slightly slower in both profiles, and closures are slightly slower in `opt z` and about unchanged in `release`. Workload checksums are identical before and after (`order` sent=1000, `loop` 871213, `objects` 52|…, `closures` 25196).

### Binary size, memory, compile time
| Metric | `opt z` before | `opt z` after | `release` before | `release` after |
|---|---:|---:|---:|---:|
| Bare Blood baseline (`println`-style "ok") | 80,200 B (78.3 KiB) | 80,200 B (78.3 KiB) | 178,504 B (174.3 KiB) | 178,504 B (174.3 KiB) |
| `cli` binary | 358,808 B (350.4 KiB) | 362,904 B (354.4 KiB) | 567,704 B (554.4 KiB) | 571,800 B (558.4 KiB) |
| `cli` delta over baseline | +278,608 B (+272.1 KiB) | +282,704 B (+276.1 KiB) | +389,200 B (+380.1 KiB) | +393,296 B (+384.1 KiB) |
| `examples/order_created` binary | 358,728 B (350.3 KiB) | 358,728 B (350.3 KiB) | 567,624 B (554.3 KiB) | 567,624 B (554.3 KiB) |
| `benches` binary | 371,016 B (362.3 KiB) | 375,112 B (366.3 KiB) | 584,008 B (570.3 KiB) | 584,008 B (570.3 KiB) |
| Peak RSS, `cli` on a small script (median of 5) | 2,384 KiB | 2,400 KiB | 2,588 KiB | 2,496 KiB |
| Peak RSS, `order_created` demo (median of 5) | 2,380 KiB | 2,332 KiB | 2,496 KiB | 2,492 KiB |
| Peak RSS, bare baseline | 1,412 KiB | 1,412 KiB | 1,584 KiB | 1,584 KiB |
| Clean compile of `cli` (median of 5, empty compiler cache) | 3.15 s | 3.07 s | 3.15 s | 3.01 s |
| VM tracked heap / steps (`order_created` demo) | 2,997 B / 113 | 2,997 B / 113 | 2,997 B / 113 | 2,997 B / 113 |

Peak RSS varies by roughly ±150 KiB between runs, so the RSS differences are within noise.

### Lines of code (`wc -l`)
| Part | Lines |
|---|---:|
| `blood_es/` library sources (bytecode, lexer, compiler, value, vm) | 4,445 |
| `blood_es/` including `tests.blood` (483) and `package.blood` (4) | 4,932 |
| `cli/` | 45 |
| `examples/order_created/` | 104 |
| `benches/` | 250 |
| `workspace.blood` | 3 |
| Whole workspace | 5,334 |

For comparison, v0.3.0 before the cleanup had 4,379 library lines and 4,988 lines in total, including the demo and `--bench` code inside `main.blood`.

### Optimizations in this pass
- **Lexer:** scanning reads a byte view of the source (`let bytes: [u8] = lx.src`) instead of calling `s.byte(i)` each time, and string/template literal bodies are copied one run at a time up to the next quote, escape, newline, backtick, or `${`.
- **Compiler:** arrow-function lookahead (`is_arrow_params`) scans the lexer in place and rewinds saved position/line/template-depth state, instead of cloning the lexer state (which copied the whole source text).
- **VM:** built-in method arguments stay on the value stack while the method runs (`call_builtin` takes `arg_start`/`argc`), and array/string callbacks (`filter`, `map`, `flatMap`, `find`, `some`, `every`, `reduce`, `sort` comparators) are invoked through `invoke_callback`, which pushes closure arguments directly onto the stack. Both avoid allocating an argument `Vec` per call.
