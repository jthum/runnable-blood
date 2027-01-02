# Runnable vs Luau (`mlua`) Pilot Benchmark

Reproducible pilot comparing Runnable (Blood `0.0.30`, `verification/runnable_pilot/`) against Luau via `mlua` (Rust, `verification/luau_pilot/`) across four comparable workloads plus idle VM memory and stripped binary size.

## Tool Versions & Hardware
- **Runnable:** Blood `0.0.30` (`#b47e811c`)
- **Luau (`mlua`):** `mlua 0.12.3` (`features = ["luau", "vendored", "serialize"]`), `luau0-src 0.24.1+luau748` (Luau 0.748), `serde_json 1.0`
- **Rust:** `rustc 1.101.0` / `cargo 1.101.0`
- **Box hardware:** Intel Xeon Processor (8 vCPUs, 1 thread/core), 15 GiB RAM, Linux `6.12.115+ x86_64`

## Exact Reproduction Commands

### 1. Luau (`mlua`)
```bash
cd verification/luau_pilot
cargo build --release           # add --offline if crates are cached
./target/release/luau_pilot
./target/release/luau_pilot mem_idle
cp target/release/luau_pilot /tmp/luau_pilot_s && strip /tmp/luau_pilot_s && stat -c '%n %s' /tmp/luau_pilot_s
```

### 2. Runnable
```bash
blood build runnable_pilot.main --release -o /tmp/runnable_pilot
/tmp/runnable_pilot
cp /tmp/runnable_pilot /tmp/runnable_pilot_s && strip /tmp/runnable_pilot_s && stat -c '%n %s' /tmp/runnable_pilot_s
# Idle VM RSS (1,000 VMs):
blood build mem_audit.main --release -o /tmp/mem_audit
/tmp/mem_audit idle
```

## Caveats
- `mlua`'s `Lua::new()` initializes Luau's standard library and Rust registry (~450 µs and ~194 KiB/VM); a direct C++ Luau embedding pooling one `lua_State` with `lua_newthread` coroutines would reduce per-request startup and idle memory at the cost of shared-VM isolation.
- In W3 (CMS handler), `mlua` serializes through `serde_json` across FFI while Runnable uses its built-in `vm.to_json`.
- Observed process-memory multipliers in `mem_audit` are workload-specific measurements, not guaranteed upper bounds.
