# Runnable

The Blood implementation of Runnable, in the `runnable-blood` repository (formerly `blood-es`).

A lean, pure-Blood bytecode compiler and sandboxed VM for a synchronous, strict ECMAScript subset — built for CMS plugins and agentic harness scripts with zero C/C++ dependencies.

## Design Goals
- **One clean way to do things:** modern, readable ES subset without legacy JS baggage (`var`, `this`, `class`, `new`, prototypes, `==`, `eval`, `RegExp`, `async`/`await`).
- **Tiny footprint:** single-pass Pratt bytecode compiler (`clox`-style, zero AST structs), flat arena heap with compact mark-sweep GC and freelist slot reuse.
- **Capability-based sandboxing:** no ambient authority, deny-by-default imports decided by a single host service, per-execution instruction budget, byte-level memory cap, call-depth and nesting caps, and optional wall-clock timeout.

## Supported Subset (v0.3.0)
- **Bindings & scoping:** block-scoped `const` and `let`, object/array destructuring with aliases and defaults (`const { email, tier: t = "standard" } = cust`, `const [a, b = 0] = xs`).
- **Functions & closures:** `function` declarations/expressions, arrow functions (`x => expr`, `(a, b = 1) => { ... }`), default parameters, mutable captured upvalues, recursion.
- **Data & literals:** plain objects `{ a: 1, b }` (shorthand & spread `{ ...a, vip: true }`), arrays `[1, ...xs, 2]`, template literals with `${...}` interpolation.
- **Control flow & operators:** `if`/`else`, `while`, `for (const x of list)`, `break`, `continue`, `return`, `try`/`catch`/`throw`, `?.`, `??`, `typeof`, ternary `?:`, `===`, `!==`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*`, `/`, `%`, `!`, `&&`, `||`, `=`, `+=`, `-=`, `*=`, `/=`.
- **Modules:** top-level `import { a, b as c } from "mod"` with optional ES import attributes (`with { key: "value" }`), `export const/let/function`, `export { a }` — supporting mounted host modules, pre-registered scripts (`vm.add_script`), and sources supplied by the `Host` service, with per-instance caching and circular-import detection.
- **Built-ins:**
  - `Array`: `Array.isArray`, `.filter`, `.map`, `.flatMap`, `.find`, `.reduce`, `.some`, `.every`, `.includes`, `.slice`, `.sort`, `.join`, `.push`, `.length`
  - `String`: `.trim`, `.split`, `.slice`, `.replace`, `.toLowerCase`, `.toUpperCase`, `.includes`, `.startsWith`, `.endsWith`, `.length`
  - `Object`: `Object.keys`, `Object.values`, `Object.entries`
  - `Math`: `Math.floor`, `Math.ceil`, `Math.round`, `Math.min`, `Math.max`, `Math.abs`
  - `JSON`: `JSON.parse`, `JSON.stringify`

## Security Model
- **No ambient authority:** scripts have no filesystem, network, process, environment, clock, or `eval` access. The only globals are `JSON`, `Object`, `Array`, and `Math`. Everything else must be mounted by the host with `vm.mount(module, symbols)` or supplied by the `Host` service.
- **Build-time capability bound:** `runnable/package.blood` declares `caps: [.Clock]`, and embedding packages grant the same in their `Dep`. Blood checks this for downloaded dependencies. For a local workspace path, Blood bounds what the package can `provide` but not access passed in by a caller, so the `needs { std.sys.Clock }` signatures are what show it there.
- **Strict import default:** under `Host.Strict`, and under any custom host that does not write `resolve`, only the entry script may import mounted capabilities. A script it imports gets none, and trying raises `EsError.ImportDenied`. Imported scripts can still import other registered scripts, which run under the same restriction. For trusted code where every script should see every capability, provide `Host.Permissive`.
- **Resource limits (`Limits`):**
  - `max_steps`: aborts infinite loops (`EsError.StepLimit`). See [Resource Budgets](#resource-budgets).
  - `max_memory_bytes`: arena byte accounting with automatic mark-sweep GC (`EsError.MemoryLimit`)
  - `max_call_depth`: blocks runaway recursion and long import chains (`EsError.CallDepthLimit`)
  - `max_duration_ms`: optional wall-clock timeout checked every 1,024 steps and after each host call (`EsError.Timeout`). Set it for untrusted scripts.
- **Bounded nesting:** the compiler rejects nesting beyond `MAX_NESTING` (256 active statement and expression levels, roughly 250 parentheses or 85 nested function expressions) with a `SyntaxError`. String conversion and `JSON` stop at 64 levels and cap their output; cyclic arrays stringify as in ES.
- **Uncatchable sandbox errors:** JS `try`/`catch` cannot catch limit, timeout, or import errors.
- **Isolation between VMs:** each `Vm` has its own heap, even when sharing a compiled `Program`.
- **Multi-frame stack traces:** runtime errors and uncaught throws include function names and line numbers.

**Maturity:** Runnable has had one fuzzing pass (see `fuzz/`) and a set of adversarial tests. It is not battle-tested like Luau, which has faced years of attackers. Compile time and compiled bytecode are not charged against `Limits` (see below), so cap source size in the host, and keep `max_call_depth` modest because callbacks and imports use the native stack. For hostile third-party code, consider process-level isolation as well.

## Resource Budgets
- **Per run:** every `eval`, `run` and `call` starts with a fresh step budget and a fresh deadline. Imported modules and callbacks share the budget of the run that loads or invokes them. After a run, `vm.steps` holds what it used. For a limit across several runs, add those up in the host and update limits with `vm.set_limits(...)` before the next one. The memory cap covers the whole VM.
- **Steps:** one per instruction and one per element moved by `sort`. Native work adds one step per 256 bytes touched, counting an array element as 16 bytes and a property as 40: string methods, `length` and indexing of long strings, concatenation, `join`, `includes`, `slice`, spread, `flatMap` copying, array growth, `Object.*` and `JSON.*`. Operations under 256 bytes add nothing. Comparing two long strings is not charged separately, and `JSON.stringify` is charged for its output only after building it, though that output is capped.
- **Timeouts:** cooperative. A run stops at the next check after the deadline, so it can overshoot by up to 1,024 steps or one native operation. Compilation is not timed. Time spent in a host call counts, but Runnable cannot interrupt the host: give slow host operations their own timeout. There is no separate cancellation call.
- **Memory:** `vm.memory_used()` is a logical estimate of live strings, arrays, objects, closures, captured variables and retained handles. It excludes the value stack and frames, compiled bytecode, registered sources, module and host-function records, spare capacity the allocator keeps, collector scratch space, and temporary buffers inside built-ins. `join`, string conversion and `JSON.stringify` stop building once their output would pass the cap. Other built-ins may hold a temporary copy of their input, and `split` builds its list of parts before charging it. Process memory will therefore be higher than `memory_used()`.
- **Collection:** checked every 64 steps and after `vm.call`, once the heap is 75% full and has grown by half the space left after the previous collection (at least 1/32 of the cap). Concatenation, spread and built-ins also collect first when their estimated result would not fit. Other allocations do not retry, so a run can still hit `MemoryLimit` while some garbage is uncollected.
- **Left to the host:** source size, the number of modules and host calls, output size, and how many scripts one VM loads. Every `eval` and `run` keeps its bytecode for the life of the VM, so load a script once and `call` into it, and use a new VM for a new revision.

## Host API Quickstart
A VM has three ways in: `vm.eval(source)`, `vm.run(program)`, and `vm.call(function, args)`. Everything a script asks of its embedder goes to one Blood service, `runnable.Host`, which you provide once around that code.

```blood
// A host that only answers calls. Imports keep the strict default.
layer Greeter: runnable.Host {
    fn call(call: runnable.HostCall, mut vm: runnable.Vm) -> runnable.Value fails { runnable.EsError } {
        vm.str_val("hello from ${call.name}")?
    }
}

// In main:
provide { Greeter } {
    let vm = runnable.Vm.new(runnable.Limits.default())
    vm.mount("greet", ["hello"])
    let _ = vm.eval("import { hello } from 'greet'\nexport const hi = () => hello()")?
    let hi = vm.get_export("hi") ?? runnable.Value.Undefined
    let _ = vm.call(hi, [])?

    // Compile once, run across isolated VMs:
    let prog = runnable.compile("1 + 1")?
    let other = runnable.Vm.new(runnable.Limits.default())
    let _ = vm.run(prog)?
    let _ = other.run(prog)?
}
```

- `Host.call(call, vm)` answers a call to a mounted function. `call` has `caller` (the instance id of the module whose code made the call), `module`, `name`, and `args`. The default returns `undefined`.
- `Host.resolve(req)` decides an import. The default is the strict policy.
- `Host.Strict` is what `main` gets when it declares `needs { runnable.Host }` and provides nothing. `Host.Permissive` grants every script every capability. Tests provide a layer explicitly. Helpers that run scripts declare `needs { std.sys.Clock, runnable.Host }`.

**Why a service.** In Blood, trait methods must be pure and capturing closures cannot be stored, so a host kept inside the VM could not touch a database, files, or the network. A service layer can: add the services it uses to the layer, as in `layer App: runnable.Host needs { std.sys.Fs }`. Two consequences follow. Mutable host state lives in a `Mutex` (or a `std.cell.Cell` for small values), because layers cannot borrow mutably. And the host reports failures as `EsError`, so map other errors onto it.

## Value Lifetimes
A raw `runnable.Value` is a short-lived reference into one VM's heap. The collector does not track raw values held by the host, and freed slots are reused, so a stale raw value can silently point at something else.

- **Arguments to `Host.call`** stay alive until that call returns. Values the host creates during the call are not tracked, so do not call `vm.gc()` while holding them.
- **Results of `eval`, `run` and `call`**, and values the host builds with `str_val`, `obj_new` and `arr_new`, are valid until the next `eval`, `run`, `call` or `gc`. Read them, convert them with `to_json`, or retain them before then. Passing a fresh value straight into the next `call` is fine.
- **Exports** returned by `get_export` stay alive while that export is not overwritten.
- **Persistent references**, such as callbacks a script registers, use `vm.retain(value)`, which returns a `Handle`. `vm.get(handle)` gives the value back and `vm.release(handle)` lets it go. A released handle, or one from another VM, is rejected. Each handle costs 32 bytes of the memory cap.
- **Compiled programs** from `runnable.compile` are independent of any VM and can be run in any number of them. Each run copies the bytecode into that VM.

```blood
// In Host.call, when a script registers a callback:
let hook = vm.retain(call.args[0])?

// Later, outside the run:
let _ = vm.call(vm.get(hook)?, [event])?
vm.release(hook)?
```

## Scoped Permissions Through the Host
Runnable supplies the mechanism and the host owns the policy.

- Every `import` statement, including one for an already cached module, goes to `resolve` as an `Import` with `importer`, `specifier`, `attrs`, `from_root`, and `is_mounted`.
- The answer is `Resolved.Capability(module)`, `Resolved.Script { id, source }`, or `Resolved.Deny(reason)`. Without `source`, the script registered under the specifier is used. For lazy loading under a built-in policy, return `req.strict().with_source(lookup(req.specifier))`; `req.permissive()` works the same way.
- Instances are cached by the host-chosen `id`, so the same source can run as separate instances. The entry script's id defaults to `"main"` and is set with `vm.set_root(id)` (which clears exports from the previous root).
- Passing a function value to another module delegates that function, by design. `caller` then names the module invoking it.

One host, with one table of grants that `resolve` writes and `call` can read. A child gets the intersection of its parent's grants and what the import asks for, and nothing when it asks for nothing:

```blood
struct Turin {
    grants: Map<str, Vec<str>> = Map.new(),          // instance id -> grants
    instances: Map<(str, Vec<str>), str> = Map.new(), // (script, grants) -> instance id
}

fn Turin.resolve(mut t: Turin, req: runnable.Import) -> runnable.Resolved {
    let held = t.grants.get_cloned_str(req.importer) ?? []
    if req.is_mounted {
        if held.contains(req.specifier) { return runnable.Resolved.Capability(req.specifier.clone()) }
        return runnable.Resolved.Deny("not granted: ${req.specifier}")
    }
    let wanted = (req.attr("allow") ?? "").split(",")
    let kept = held.filter { cap => wanted.contains(cap) }
    // Same script and same grants share an instance; different grants never do.
    let key = (req.specifier.clone(), kept.clone())
    if t.instances.get_cloned(key) is .Some(id) { return runnable.Resolved.Script { id } }
    let id = "script#${t.instances.len()}"
    t.instances.insert(move key, id.clone())
    t.grants.insert(id.clone(), move kept)
    runnable.Resolved.Script { id: move id }
}

fn Turin.call(mut t: Turin, call: runnable.HostCall, mut vm: runnable.Vm) -> runnable.Value fails { runnable.EsError } {
    // call.caller says which instance is asking.
    vm.str_val("${call.caller} called ${call.module}.${call.name}")?
}

layer Turin.Host(state: Shared<Mutex<Turin>>): runnable.Host {
    fn resolve(req: runnable.Import) -> runnable.Resolved {
        state.with_mutex { t => t.resolve(req) }
    }
    fn call(call: runnable.HostCall, mut vm: runnable.Vm) -> runnable.Value fails { runnable.EsError } {
        state.with_mutex { t => t.call(call, mut vm)? }
    }
}
```

```blood
let turin = Turin {}
turin.grants.insert("main", ["db", "git"])
let state = Shared.new_mutex(move turin)
defer state.release_mutex()

let vm = runnable.Vm.new(runnable.Limits.default())
vm.mount("db", ["read"])
vm.mount("git", ["push"])
vm.add_script("./report.js", "import { read } from 'db'\nexport const out = read()")
provide { Turin.Host(state) } {
    let result = vm.eval("import { out } from './report.js' with { allow: 'db,mail' }\nout")?
    // result is "script#0 called db.read"
}
```

A host call cannot start another run of the same VM: `eval`, `run` and `call` fail there without disturbing the run in progress. To invoke a callback, retain it and call it after the current run returns. Running a different VM from inside `call` is allowed; release the lock first so that run can take it.

## Differences from ECMAScript
- **Strings** are UTF-8. `length`, indexing, `slice` and `split("")` count Unicode scalar values, not UTF-16 code units. Results match ES except for characters outside the Basic Multilingual Plane, such as most emoji, which count as one. Combining marks count separately. Unpaired surrogates and octal escapes are rejected.
- **Exports are snapshots** of the value when the `export` statement runs. Reassigning an exported `let` later is not visible to importers or the host. Exported objects and arrays are shared, so changes inside them are visible. Expose changing state through a function.
- **JSON** follows RFC 8259. Numbers become 64-bit floats: out-of-range values parse as `Infinity` or `0`, and `NaN` and `Infinity` serialize as `null`. With duplicate keys the last value wins, in the first key's position. Unpaired surrogate escapes are rejected. `JSON.stringify` treats `undefined` and functions (closures, host functions, and the `Object` and `Array` globals) as ES does: at the top level it returns `undefined`, inside objects it omits the property, and inside arrays it writes `null`. The `JSON` and `Math` globals serialize as `{}`, as in ES. The host helper `vm.to_json(v)` produces the same text, except that a top-level `undefined` or function becomes the string `"null"`, because it always returns JSON text.
- **Errors:** `catch` only receives values thrown by scripts. Runtime errors such as reading a property of `null` end the run.
- **Unsupported syntax:** `for (;;)`, `++`/`--`, `**`, bitwise operators, `switch`, labels, rest parameters and rest patterns, computed and numeric keys in literals, array holes, default and namespace imports, and hex, exponent and separated number literals. `let`, `const` and imports are hoisted to the top of their scope but stay uninitialized until their declaration runs, as in ES: a closure may refer to its own binding or to one declared later in the same scope, and reading or assigning a binding before it is initialized fails at runtime with `cannot access a lexical binding before initialization`. `function` declarations are not hoisted, so a call before the declaration fails.
- **Built-ins:** array callbacks receive only the element (`reduce` receives the accumulator and element). `sort` is stable and leaves the array unchanged if the comparator throws. `includes` does not find `NaN`. `replace` is literal. `for..of` accepts only arrays. `Math.round` rounds halves away from zero, and `Math.min()` and `Math.max()` need an argument. Object keys keep insertion order.

## Workspace Layout
`runnable-blood` is a Blood workspace. The library is separate from the command-line runner, the demo, the benchmarks, the fuzzer, and the conformance runner, so embedding `runnable` never pulls in demo, benchmark, or test code.

```
workspace.blood              workspace members: runnable, cli, examples/*, benches, fuzz, conformance_runner
runnable/                    the library (no entry point)
  bytecode.blood             bytecode format and chunks
  lexer.blood                lexer
  compiler.blood             single-pass Pratt compiler
  value.blood                values and arena heap / GC
  host.blood                 the Host service, its request types, and built-in hosts
  vm.blood                   VM, built-ins, modules, limits
  tests.blood                test suite (51 tests)
cli/                         runnable: run one script from a file or stdin
examples/order_created/      order.created hook demo with mounted host modules
benches/                     external benchmark harness (order, loop, objects, closures)
fuzz/                        external fuzzer and its seed corpus
conformance/                 shared conformance corpus: NAME.js + NAME.expected
conformance_runner/          external runner that checks this implementation against conformance/
```

## Conformance Corpus
`conformance/` holds plain ES scripts that any Runnable implementation must run the same way. Each case is a script `NAME.js` and its expected outcome `NAME.expected`. The script runs as the entry script in a fresh VM with default `Limits` and the strict host: no mounted capabilities and no registered scripts. `NAME.expected` records the outcome:

```
ok                 the script completed with undefined
ok                 the script completed with a value, printed as the CLI prints it
<value>
error              the script failed to compile or run
<message>          EsError.message(), including the stack trace lines
```

The corpus covers the language, built-ins, limits, nesting, and hardening behavior that can be expressed as a single script. Behavior that depends on the host API (mounted modules, registered scripts, scoped grants, timeouts, shared programs) stays in `runnable/tests.blood`.

```sh
blood build runnable_conformance.main --release -o runnable-conformance
./runnable-conformance             # reads conformance/; exits 1 on any mismatch
# conformance: cases=50 passed=50 failed=0
```

The runner also fails when a script has no `.expected` file or an `.expected` file has no script. A future `runnable-rust` implementation must pass the same `conformance/` corpus unchanged.

## Commands
```sh
# Typecheck and test (from the workspace root, or inside runnable/)
blood check
blood test                   # executed=45 passed=45 failed=0 refused=0

# CLI: run a script file, or pipe a script on stdin
blood build runnable_cli.main --release -o runnable
./runnable script.js
echo 'const xs = [1, 2, 3]
xs.filter(x => x > 1).length' | ./runnable
# prints: 2

# order.created demo (mounts the "hooks" and "mail" host modules)
blood build order_created.main --release -o order-created && ./order-created
#   sent_count=1
#   payload={"to":"ada@example.com","subject":"Your 2 downloads are ready","body":"Items: Blood Pocket Guide, VM Design Notes"}
#   steps=32 mem_bytes=2997      (steps of the last call)

# Benchmarks (1,000 iterations per workload; prints total_ns and a result checksum)
blood build runnable_benches.main --release -o runnable-benches
./runnable-benches                 # all workloads
./runnable-benches order           # one of: order, loop, objects, closures

# Fuzzing: optional case count and first seed; 'replay SEED' prints and reruns one case
blood build runnable_fuzz.main --release -o runnable-fuzz && ./runnable-fuzz 50000

# Conformance corpus
blood build runnable_conformance.main --release -o runnable-conformance && ./runnable-conformance

# Smallest binaries
blood build runnable_cli.main --release --opt z --lto full -o runnable && strip runnable
```

## Measured Benchmarks (Blood `0.0.25`, Linux x86_64, Clang `19.1.7`)

### Lifetime, governance and JSON fixes
Compared with `25b50c3`. Median of 5 interleaved runs of 1,000 iterations, µs per iteration. Checksums are identical. The `order` host now retains its callback and reads it through a handle.

`release`:

| Workload | `25b50c3` | now | change |
|---|---:|---:|---:|
| order cold | 7.53 | 7.92 | +5.1% |
| order warm | 1.53 | 1.60 | +4.7% |
| loop cold | 3817.04 | 3981.91 | +4.3% |
| loop warm | 3821.70 | 3961.95 | +3.7% |
| objects cold | 281.71 | 301.03 | +6.9% |
| objects warm | 268.55 | 287.95 | +7.2% |
| closures cold | 1398.35 | 1411.82 | +1.0% |
| closures warm | 1389.76 | 1388.79 | -0.1% |

`opt z`:

| Workload | `25b50c3` | now | change |
|---|---:|---:|---:|
| order cold | 10.21 | 10.49 | +2.7% |
| order warm | 2.05 | 2.27 | +10.6% |
| loop cold | 5184.27 | 5222.04 | +0.7% |
| loop warm | 5185.40 | 5194.63 | +0.2% |
| objects cold | 357.44 | 378.78 | +6.0% |
| objects warm | 342.72 | 364.70 | +6.4% |
| closures cold | 1801.34 | 1813.96 | +0.7% |
| closures warm | 1793.29 | 1811.92 | +1.0% |

Most of the `objects` cost comes from charging native work. The stripped `opt z` CLI grew from 367,000 B to 379,288 B (text column 353,229 B to 363,626 B).

Two targeted changes, measured with one-off `release` microbenchmarks (best of 5):
- Objects with more than 32 properties get a hash index. Parsing and reading a 1,000-key object went from about 2.9 ms to 0.26 ms, and 64 keys got about 30% faster. Objects of 4 to 32 keys were within a few percent.
- `sort` is a stable merge sort. 1,000 random numbers went from about 9.7 ms to 0.44 ms and 4,000 from 157 ms to 2.2 ms. Already sorted input is slower (1,000 numbers: 0.04 ms to 0.23 ms), and sorting needs scratch space of twice the array.

Not adopted, for lack of a worthwhile gain: reading property names without copying them (about 5% on a property-only loop, under 2% on `objects`), shared bytecode across VMs, reordering built-in dispatch, and leaner collector scratch work.

### Host service redesign and performance recovery (earlier measurement)
`182e9b0` is before hardening, `e3631b7` added hardening and import hooks, and "now" is `4132654`. Median of 5 interleaved runs of 1,000 iterations, each profile pinned to its own core. Checksums are identical. The `order` benchmark host now keeps its state in a `Mutex`, like a typical stateful host.

`opt z`, µs per iteration:

| Workload | `182e9b0` | `e3631b7` | now | vs `182e9b0` | vs `e3631b7` |
|---|---:|---:|---:|---:|---:|
| order cold | 9.80 | 10.84 | 10.10 | +3.1% | −6.9% |
| order warm | 2.09 | 2.11 | 2.03 | −2.8% | −3.6% |
| loop cold | 5,077.3 | 5,014.2 | 5,304.4 | +4.5% | +5.8% |
| loop warm | 5,079.5 | 5,014.7 | 5,331.6 | +5.0% | +6.3% |
| objects cold | 366.3 | 372.8 | 358.8 | −2.0% | −3.8% |
| objects warm | 350.1 | 354.8 | 341.8 | −2.4% | −3.7% |
| closures cold | 1,801.4 | 1,794.3 | 1,875.5 | +4.1% | +4.5% |
| closures warm | 1,793.6 | 1,775.6 | 1,844.9 | +2.9% | +3.9% |

`release`, µs per iteration:

| Workload | `182e9b0` | `e3631b7` | now | vs `182e9b0` | vs `e3631b7` |
|---|---:|---:|---:|---:|---:|
| order cold | 7.41 | 8.16 | 7.54 | +1.8% | −7.5% |
| order warm | 1.51 | 1.61 | 1.55 | +2.6% | −3.9% |
| loop cold | 3,962.3 | 4,079.5 | 4,057.7 | +2.4% | −0.5% |
| loop warm | 3,931.2 | 4,086.1 | 4,071.5 | +3.6% | −0.4% |
| objects cold | 291.9 | 311.7 | 290.1 | −0.6% | −6.9% |
| objects warm | 277.9 | 294.5 | 279.1 | +0.4% | −5.2% |
| closures cold | 1,364.8 | 1,429.6 | 1,382.3 | +1.3% | −3.3% |
| closures warm | 1,371.1 | 1,394.9 | 1,377.1 | +0.4% | −1.3% |

These changes removed no limit or safety check:

- The `Host` service replaced the two closures threaded through the VM. As a code generation side effect, the unchanged compiler now runs about 6% (release) to 9% (opt z) fewer instructions on the `order` script. Most of the earlier compile overhead had come from how Blood compiled the wrapper around statement parsing in `e3631b7`.
- Concatenation, `join`, and `JSON.stringify` write strings and numbers straight into their output instead of through temporaries, and joining a flat array no longer allocates an ancestry list. The same depth, budget, cycle, and size checks apply.
- Bytecode line runs are updated in place.

In `opt z`, loop and closures execute about the same number of instructions as `e3631b7` but measured 4–6% slower; the cause was not found.

The stripped `opt z` CLI is still 362,904 B. Its total code and read-only data (`size` text column) is 352,755 B, against 352,245 B at `e3631b7` and 348,439 B at `182e9b0`. The library sources are 4,772 lines (−34). A further 100,000 fuzz cases ran with no crashes or hangs.

### Cost of sandbox hardening and import hooks (earlier measurement)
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
| `runnable/` library sources (bytecode, lexer, compiler, value, vm) | 4,445 |
| `runnable/` including `tests.blood` (483) and `package.blood` (4) | 4,932 |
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

## License

MIT. See [LICENSE](LICENSE).
