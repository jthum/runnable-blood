# Runnable 02 — Baseline vs Final Measurements

All measurements were captured on the same machine and toolchain, with benchmarks kept outside the shipped binary.

## Current official binary size

All binary sizes below are for `--release --opt z --lto full --strip-blame`, followed by `strip`, unless stated otherwise.

| Artifact | Stripped size |
|---|---:|
| `min_host_with_final` (host with Runnable) | 280,752 B |
| `min_host_without` (primary reference host) | 59,568 B |
| **Official incremental Runnable footprint** | **221,184 B (216 KiB)** |
| Historical/alternative incremental size vs `host-plain` (75,952 B) | 204,800 B (200 KiB) |

The primary reference, `min_host_without`, is the minimal counterpart of `min_host_with_final`: it reads `Clock.now()` and writes a constant string. `host-plain`, used for earlier measurements, formats the clock value as a `u64` and provides `std.sys.Host`, making it 16,384 B (16 KiB) larger. Its incremental figures are therefore 16 KiB smaller. Tables below derive the primary increments by subtracting 59,568 B from the recorded host-with-Runnable binary sizes and retain the `host-plain` figures for historical comparison. Changes between commits are identical under either reference.

## Environment
- **Toolchain:** Blood `0.0.28` (`#de7e0ab5`)
- **Machine:** `linux-x86_64`, 8-core Intel Xeon
- **Original baseline commit:** `bfe255c` (`main`, Runnable 01 / ES-subset, verified 51/51 tests & 58/58 conformance on Blood `0.0.28`)
- **Initial `lang-02` commit:** `d460476` (Runnable 02 + in-VM `CallbackIter`, before footprint diet)
- **Historical lean build:** post-diet `4e08c3d` (Stages A–C footprint cuts)
- **Current baseline measurements:** section 9
- **Size flags:** `blood build --release --opt z --lto full --strip-blame` followed by `strip`
- **Speed flags:** `blood build --release` (5 runs per benchmark; medians reported)

---

## 1. Historical Binary Size (Stripped, Bytes)

| Artifact | Original baseline (`bfe255c`) | Initial `lang-02` (`d460476`) | Lean build (`4e08c3d`) | Delta vs original baseline | Delta vs `d460476` |
|---|---:|---:|---:|---:|---:|
| Primary reference `min_host_without` | 59,568 B | 59,568 B | 59,568 B | — | — |
| Host **with** Runnable (`--opt z --lto full --strip-blame`) | 313,520 B | 297,136 B | **243,888 B** | **-69,632 B (-22.2%)** | **-53,248 B (-17.9%)** |
| **Incremental Runnable engine size** (primary) | **253,952 B** (248.0 KiB) | 237,568 B (232.0 KiB) | **184,320 B** (180.0 KiB) | **-69,632 B (-27.4%)** | **-53,248 B (-22.4%)** |
| Historical/alternative reference `host-plain` | 75,952 B | 75,952 B | 75,952 B | — | — |
| Historical/alternative incremental size vs `host-plain` | 237,568 B (232.0 KiB) | 221,184 B (216.0 KiB) | 167,936 B (164.0 KiB) | -69,632 B (-29.3%) | -53,248 B (-24.1%) |
| CLI (`--opt z --lto full --strip-blame`, stripped) | 325,888 B | 309,504 B | **256,256 B** | **-69,632 B (-21.4%)** | **-53,248 B (-17.2%)** |
| CLI (`--opt z --lto full`, stripped, blame kept) | 387,480 B | 362,904 B | **305,560 B** | **-81,920 B (-21.1%)** | **-57,344 B (-15.8%)** |

### Footprint Reduction Stages (Minimal Host WITH Runnable, Stripped)
| Stage | What Was Cut | Size After | Saved |
|---|---|---:|---:|
| Pre-diet (`d460476`) | — | 297,136 B | — |
| **Stage A** | Duplicate native array HOF loops (7 methods), full-Unicode case tables (`std.text.lower`/`upper` → ASCII), `std.text.split` | 272,560 B | **-24,576 B (-24.0 KiB)** |
| **Stage B** | ES-module `resolve_import`, `Instance`, `exports`, `scripts`, `set_root`, `add_script`, `ImportAttr`, `Resolved`, `Host.resolve`, `OP_EXPORT` (Section 15 open) | 256,176 B | **-16,384 B (-16.0 KiB)** |
| **Stage C** | ES `arr.sort` + `invoke_callback`, `parse_canonical_index`, `ArrayGlobal` (`Array.isArray`), `Object.values`/`entries`, `concat_text`, `TextBuf.path`, `std` substring searchers (`find_byte_far`/`find_pair_*`) | **243,888 B** | **-12,288 B (-12.0 KiB)** |
| **Total Stages A–C** | | **243,888 B** | **-53,248 B (-52.0 KiB)** |

---

## 2. Symbol Breakdown (Unstripped `--opt z --lto full --symbols`, Added by Runnable)

| Area | Pre-diet (`d460476`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| `runtime/other` (`qconst_val_*` Ryu/float tables ~26.8 KiB + `.loc`/`.fn`/`.lsite` blame tables stripped by `--strip-blame`) | 69,979 B | 63,262 B | -6,717 B |
| `runnable: compiler/bytecode` | 33,834 B | 28,766 B | -5,068 B |
| `std: other` (pulled by runnable) | 32,579 B | 22,572 B | -10,007 B |
| `runnable: VM exec_loop` | 17,245 B | 15,270 B | -1,975 B |
| `runnable: builtins` | 17,227 B | 12,645 B | -4,582 B |
| `std: str/utf8` (pulled by runnable) | 15,223 B | 12,020 B | -3,203 B |
| `std: float/num` (pulled by runnable) | 10,631 B | 10,631 B | 0 B |
| `runnable: heap/GC/value` | 9,951 B | 9,232 B | -719 B |
| `runnable: JSON` | 9,001 B | 8,454 B | -547 B |
| `std: Map/Hash` (pulled by runnable) | 7,775 B | 798 B | **-6,977 B** |
| `runnable: host/modules/imports` | 6,304 B | 1,964 B | **-4,340 B** |
| `runnable: other` | 5,852 B | 5,740 B | -112 B |
| `runnable: VM other` | 4,772 B | 3,556 B | -1,216 B |
| `runnable: lexer` | 4,373 B | 4,328 B | -45 B |
| `runnable: callbacks/iter` | 2,122 B | 2,884 B | +762 B |
| `std: Vec` (pulled by runnable) | 2,743 B | 1,879 B | -864 B |
| `runnable: errors/traces` | 1,004 B | 1,001 B | -3 B |
| **Total added symbols (with blame/symbols)** | **250,814 B** | **205,201 B** | **-45,613 B** |

---

## 3. Execution Speed (5-Run Medians)

| Benchmark | Baseline (`bfe255c`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| `order` cold compile + run (1,000 iters) | 9,004 ns/iter | **7,543 ns/iter** | **-16.2% faster** |
| `order` warm cached run (1,000 iters) | 1,654 ns/iter | **1,534 ns/iter** | **-7.3% faster** |
| `objects` cold callback-heavy (1,000 iters) | 320,668 ns/iter | **290,380 ns/iter** | **-9.4% faster** |
| `objects` warm callback-heavy (1,000 iters) | 297,793 ns/iter | **269,927 ns/iter** | **-9.4% faster** |
| Closure creation (50 × 1,000 closures) | 10,243,092 ns (205 ns/cl) | **9,992,331 ns** (200 ns/cl) | **-2.4% faster** |
| Recovery success path (50 × 1,000: `try/catch` vs `else`) | 8,477,582 ns (170 ns/call) | **7,857,424 ns** (157 ns/call) | **-7.3% faster** |
| Recovery failure path (50 × 1,000: `throw` vs `fail`) | 9,572,634 ns (191 ns/call) | **7,666,361 ns** (153 ns/call) | **-19.9% faster** |

---

## 4. Collection Callbacks A/B: Native Re-entry vs In-VM `CallbackIter`

| Metric | Native re-entry (`lang-02` pre-Stage 3) | In-VM `CallbackIter` (`lang-02`) | Delta |
|---|---:|---:|---:|
| CLI stripped size (`--opt z --lto full --strip-blame`) | 305,408 B | 309,504 B (→ **256,256 B** after Stages A–C) | +4,096 B before diet |
| `order` warm (1,000 iters) | 1,480 ns/iter | 1,534 ns/iter | parity |
| `objects` warm (callback-heavy, 1,000 iters) | 319,565 ns/iter | **269,927 ns/iter** | **-15.5% faster** |

---

## 5. Memory & Process RSS

| Metric | Baseline (`bfe255c`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| VM heap idle | 0 B | **0 B** | 0 B |
| VM heap before requests | 96 B | **0 B** | -96 B |
| VM heap peak across 200 fresh requests | 459,328 B | **341,600 B** | **-25.6% lower** |
| VM heap retained after 200 requests + GC | 64 B | **0 B** | **-64 B (zero retained)** |
| Process max RSS (`order` / `objects` / microbench) | — | 2,736 / 3,068 / 8,156 KiB | — |


---

## 6. Restored Features Above the Lean Baseline (Isolated Incremental Deltas)

Historical measurements on `min_host_with_final` (`--release --opt z --lto full --strip-blame`, stripped). The current size is listed at the top of this document.

| Commit | Feature | Min-Host WITH | Incremental vs `min_host_without` (primary) | Isolated Delta | Historical/alternative vs `host-plain` |
|---|---|---:|---:|---:|---:|
| `4e08c3d` | Lean Baseline | 243,888 B | 184,320 B | — | 167,936 B |
| `3c1a346` | Linear-time `std.text.find` / `contains` + streaming `split` | 252,080 B | 192,512 B | **+8,192 B (+8.0 KiB)** | 176,128 B |
| `a5b3328` | Unicode-aware `toLowerCase` / `toUpperCase` | 272,560 B | 212,992 B | **+20,480 B (+20.0 KiB)** *(**0 B** if host uses `std.text.lower/upper`)* | 196,608 B |
| `3f130c6` | Generic `type(value)` global | 272,560 B | 212,992 B | **+0 B** | 196,608 B |
| `ab5120e` | Stable native `arr.sort()` (homogeneous num/str) | 272,560 B | 212,992 B | **+0 B** | 196,608 B |
| `d7e77f7` | `arr.sortBy(fn)` via in-VM `CallbackIter` | **272,560 B** | **212,992 B** (208.0 KiB) | **+0 B** | 196,608 B (192.0 KiB) |

- **Final CLI size (`d7e77f7`):** `284,928 B` (`--opt z --lto full --strip-blame`, stripped) / `334,232 B` (blame kept).
- **Unicode host-sharing test (`min_host_uni_*`, host calls `std.text.lower`/`upper`):**
  - Host without Runnable: `96,432 B`
  - Host + ASCII Runnable (`3c1a346`): `272,560 B`
  - Host + Unicode Runnable (`a5b3328`): `272,560 B` → **Marginal delta = `0 B`** (100% deduplicated by LTO).

---

## 7. Independent String Benchmark: Naive Scan vs `std.text` (`--release`)

| Case | Naive byte scan / loop | `std.text` (`find` / `split`) | Speedup |
|---|---:|---:|---:|
| `find` 1 KB normal (match at end) | 658 ns | **49 ns** | **13.4×** |
| `find` 1 KB no match | 646 ns | **41 ns** | **15.8×** |
| `find` 64 KB normal (match at end) | 39,954 ns | **2,023 ns** | **19.8×** |
| `find` 64 KB Unicode (match at end) | 49,535 ns | **2,241 ns** | **22.1×** |
| `find` 1 MB normal (match at end) | 668,414 ns | **33,780 ns** | **19.8×** |
| `find` 64 KB worst-case `"aaa...ab"` (1 KB needle) | 22,032,588 ns (22 ms) | **3,454 ns** (3.45 µs) | **6,379×** |
| `split` 1 KB CSV | 950 ns | **771 ns** | 1.2× |
| `split` 64 KB CSV | 32,150 ns | **18,708 ns** | 1.7× |
| `split` 64 KB Unicode sep (`—`, 9,000 parts) | **35,377 ns** (streaming) | 146,156 ns (`Vec<str>`) | Streaming avoids `Vec<str>` |

**Decision:** Restored `std.text.find` / `s.contains` for guaranteed O(n) search + accurate linear sandbox charging, while keeping our streaming `split` loop built on `std.text.find` (best of both worlds: O(n) search + zero intermediate `Vec<str>`).

---

## 8. Side-by-Side Speed: `--release` vs `--release --opt z --lto full --strip-blame` (`d7e77f7`, 5-Run Medians)

| Benchmark | `--release` (speed opt) | `--release --opt z --lto full --strip-blame` (size opt) | Ratio (`opt z` / `release`) |
|---|---:|---:|---:|
| `order` cold (1,000 iters) | 11,278 ns/iter *(min 7,438)* | **12,703 ns/iter** | 1.13× |
| `order` warm (1,000 iters) | 1,572 ns/iter *(min 1,499)* | **2,238 ns/iter** | 1.42× |
| `objects` cold (1,000 iters) | 331,095 ns/iter *(min 291,388)* | **392,645 ns/iter** | 1.19× |
| `objects` warm (1,000 iters) | 273,187 ns/iter *(min 268,863)* | **376,389 ns/iter** | 1.38× |
| Closures (50 × 1,000) | 16.73 ms (335 ns/cl) | **16.17 ms** (323 ns/cl) | 0.97× (parity) |
| Recovery success `else` (50 × 1,000) | 11.97 ms (239 ns/call) | **13.32 ms** (266 ns/call) | 1.11× |
| Recovery failure `fail` (50 × 1,000) | 11.22 ms (224 ns/call) | **11.33 ms** (227 ns/call) | 1.01× (parity) |
| Memory peak / retained (200 reqs) | 341,600 B / 0 B | **341,600 B / 0 B** | identical |


---

## 9. Efficiency & Baseline Pass (`1b54e04` → final, 2027-01-01)

**Toolchain:** `blood 0.0.28 (#de7e0ab5, store vintage #b6a0044a)`  
**External harness:** `/workspace/runnable-lang02/pass_bench/` (outside shipped engine; 20 workloads, 5 runs each, output-verified).  
**Exact commands:**
```sh
B=/home/box/.blood/toolchains/v0.0.28/blood
(cd /workspace/runnable-lang02/pass_bench && $B build --release && ./pass_bench)
(cd /workspace/runnable-lang02/pass_bench && $B build --release --opt z --lto full --strip-blame && strip ./pass_bench && ./pass_bench)
(cd /workspace/runnable-lang02/min_host_with_final && $B build --release --opt z --lto full --strip-blame && strip ./min_host_with_final && stat -c '%s' ./min_host_with_final)
```

### 9.1 Binary Size (Stripped `--release --opt z --lto full --strip-blame`)

| Commit | Change | `min_host_with_final` | Delta | Incremental vs `min_host_without` (59,568 B, primary) | Historical/alternative vs `host-plain` (75,952 B) |
|---|---|---:|---:|---:|---:|
| `1b54e04` | Baseline | 280,752 B | — | 221,184 B (216.0 KiB) | 204,800 B (200.0 KiB) |
| `e650f97` | Interned `u8` method IDs | 280,752 B | +0 B | 221,184 B (216.0 KiB) | 204,800 B (200.0 KiB) |
| `da31972` | `str.split` / `str.replace` borrow | 280,752 B | +0 B | 221,184 B (216.0 KiB) | 204,800 B (200.0 KiB) |
| `cc4438e` | `for (key, value in obj/arr)` | 280,752 B | +0 B | 221,184 B (216.0 KiB) | 204,800 B (200.0 KiB) |

### 9.2 Reproducible Performance Baselines (5-Run Medians and Min–Max Spread)

| Benchmark | `--release` Base (`1b54e04`) | `--release` Final | Delta | `--opt z` Base (`1b54e04`) | `--opt z` Final | Delta |
|---|---:|---:|---:|---:|---:|---:|
| `compile_1000` | 4.17 ms (3.84–4.63) | 3.94 ms (3.87–4.10) | -5.6% | 7.44 ms (7.29–7.71) | 7.47 ms (7.38–7.62) | 0.5% |
| `cold_eval_500` | 5.29 ms (4.95–5.86) | 4.19 ms (3.94–4.70) | -20.9% | 6.82 ms (6.60–7.21) | 6.37 ms (6.11–6.85) | -6.6% |
| `warm_run_1000` | 3.51 ms (2.70–5.27) | 3.19 ms (2.51–4.81) | -9.0% | 4.28 ms (3.47–6.06) | 3.98 ms (3.28–5.52) | -7.2% |
| `empty_run_2000` | 0.10 ms (0.10–0.11) | 0.09 ms (0.09–0.09) | -13.5% | 0.14 ms (0.14–0.16) | 0.13 ms (0.13–0.14) | -4.3% |
| `fn_call_50k` | 8.73 ms (8.48–9.13) | 7.17 ms (7.13–7.44) | -17.8% | 13.06 ms (12.62–13.65) | 12.12 ms (12.12–12.30) | -7.2% |
| `host_call_10k` | 1.58 ms (1.55–1.87) | 1.33 ms (1.30–1.35) | -15.8% | 2.20 ms (2.17–2.25) | 2.03 ms (2.03–2.07) | -7.4% |
| `prop_rw_50k` | 8.89 ms (8.57–9.31) | 7.44 ms (7.41–7.58) | -16.3% | 12.15 ms (11.76–12.93) | 11.18 ms (11.12–15.10) | -7.9% |
| `arr_iter_50k` | 7.94 ms (7.91–8.04) | 6.82 ms (6.81–6.85) | -14.1% | 11.56 ms (11.08–12.72) | 10.76 ms (10.60–10.79) | -6.9% |
| `obj_create_10k` | 3.98 ms (3.58–6.51) | 3.52 ms (3.07–5.83) | -11.5% | 5.40 ms (4.80–8.37) | 5.04 ms (4.60–7.28) | -6.7% |
| `closure_20k` | 4.32 ms (4.29–5.65) | 3.76 ms (3.66–3.94) | -13.0% | 6.58 ms (6.14–8.09) | 5.95 ms (5.86–6.03) | -9.6% |
| `collection_hof_100` | 2.26 ms (2.24–2.30) | 1.96 ms (1.94–1.97) | -13.4% | 3.52 ms (3.48–3.54) | 3.37 ms (3.36–3.45) | -4.1% |
| `sort_nums_100` | 1.02 ms (0.99–1.10) | 0.97 ms (0.96–0.98) | -4.6% | 1.89 ms (1.86–2.18) | 1.97 ms (1.96–1.99) | 4.6% |
| `sort_strs_100` | 2.37 ms (2.35–2.54) | 2.19 ms (2.18–2.24) | -7.8% | 4.55 ms (4.50–4.58) | 4.75 ms (4.74–4.92) | 4.5% |
| `sortby_100` | 2.07 ms (1.95–2.09) | 1.90 ms (1.89–1.96) | -8.0% | 3.90 ms (3.53–3.97) | 3.54 ms (3.53–3.55) | -9.1% |
| `str_ops_500` | 0.90 ms (0.84–1.00) | 0.82 ms (0.81–0.88) | -8.4% | 1.11 ms (1.08–1.18) | 1.03 ms (1.00–1.05) | -7.6% |
| `json_rt_500` | 0.64 ms (0.64–0.66) | 0.64 ms (0.62–0.66) | -1.3% | 0.92 ms (0.91–0.93) | 0.88 ms (0.88–0.92) | -4.0% |
| `recover_ok_20k` | 3.22 ms (3.21–3.24) | 3.17 ms (3.16–3.22) | -1.5% | 5.36 ms (5.35–5.49) | 5.23 ms (5.13–5.36) | -2.5% |
| `recover_fail_20k` | 3.35 ms (3.34–3.38) | 3.27 ms (3.24–3.31) | -2.4% | 5.31 ms (5.24–5.40) | 5.00 ms (4.95–5.03) | -6.0% |
| `gc_cycle_200` | 15.42 ms (14.02–17.01) | 13.39 ms (13.37–13.41) | -13.2% | 21.05 ms (20.99–21.07) | 21.16 ms (20.63–24.11) | 0.5% |
| `vm_lifecycle_2000` | 0.50 ms (0.50–0.54) | 0.50 ms (0.49–0.51) | -1.3% | 0.73 ms (0.72–0.74) | 0.71 ms (0.71–0.73) | -2.9% |

### Watch list

Monitor these size-optimized (`--release --opt z --lto full --strip-blame`) results in future benchmark runs. The changes are small and likely within noise.

| Benchmark | `1b54e04` median | After efficiency pass median | Change |
|---|---:|---:|---:|
| `sort_nums_100` | 1.89 ms | 1.97 ms | +4.6% |
| `sort_strs_100` | 4.55 ms | 4.75 ms | +4.5% |


### 9.3 Memory Findings: 600 KB Embedded-String Breakdown (Section 5)

Measured with `/workspace/runnable-lang02/mem_probe/` on `[s1, s2, s3].sort()` where each literal is 200,001 bytes (`src_bytes = 600,037 B`):

| Component | Bytes | Inside VM Cap? | Notes |
|---|---:|---|---|
| Host source text | 600,037 B | No | Host-owned input string |
| `Program` bytecode + const pool (`code=38 B`, 4 consts) | 600,221 B | Yes (on load) | Charged via `program_bytes` while loaded |
| Runtime heap strings (`OP_CONST` clones of 3 literals) | 600,075 B | Yes | **2× storage** (const pool + heap) causes default 1 MiB cap to trip |
| Arrays + entry closure | ~224 B | Yes | Small overhead |
| **Total VM-accounted peak (`vm.mem_bytes()`)** | **1,200,520 B** | Yes | Drops to **0 B** after `vm.gc()` |
| Process RSS delta during run (`/proc/self/status` VmRSS) | +528 KB | — | `4,884 KB → 5,412 KB` |

**Memory cap scope:** `Limits.max_memory_bytes` (default 1 MiB) covers VM-accounted memory only. It does not limit overall process memory. The following allocations fall outside the cap:

- Host source text.
- Transient lexer/compiler buffers.
- `vm.mounted`, the registry of mounted host capabilities.
- Execution stacks: `stack`, `frames`, `recover_handlers`, and `iters`.
- Vec spare capacity (allocated capacity beyond the accounted contents).

### 9.4 Idle, Per-VM, and Concurrent VM Memory (Section 7)

| State | VM-Accounted (`mem_bytes`) | Process `VmRSS` | Process `VmData` | Notes |
|---|---:|---:|---:|---|
| Process start | — | 2,296 KB | 1,824 KB | Baseline process |
| 1 empty `Vm.new()` | 0 B | 2,312 KB | 1,824 KB | **Zero preallocated buffers** (all Vecs/Map start empty) |
| 1 VM with 10 mounted host fns (unimported) | 0 B | 2,380 KB | — | Host registry outside VM heap |
| 1 VM after importing 10 host fns + GC | 548 B | 2,384 KB | — | Active closure/root handles |
| Compiled unexecuted script | 685 B (`prog_bytes`) | 2,388 KB | — | Bytecode + const pool only |
| Simple exec (after / post-GC) | 32 B / 0 B | 2,388 KB | — | 32 B = 1 dead entry closure before GC |
| Callback-heavy exec (500 objs, after / post-GC) | 149,320 B / 0 B | 2,608 KB | — | 100% reclaimed on GC |
| 100 idle VMs | 0 B | 2,608 KB | 1,964 KB | All empty |
| 1,000 idle VMs | 0 B | 3,328 KB | 3,140 KB | **~720 B RSS / VM**, **~1.18 KB VmData / VM** |
| 10,000 sequential small scripts (peak / post-GC) | 320,000 B / 0 B | 3,328 KB | — | 10,000 × 32 B dead closures below 768 KiB GC threshold; RSS flat |
| Repeated warm exec (5 × 500 runs, post-GC) | 0 B → 0 B | flat | — | Zero retained growth |

### 9.5 Test & Verification Counts (Section 10)

The fuzz results in this subsection are historical, recorded at the `pre-host-baseline` tag. See section 10 for the updated fuzzer.

Verified for the pre-host baseline with Blood `0.0.28`:

- **Unit tests (`cd runnable && blood test`):** **14 unit test suites**, 14/14 passed. The suites contain **172 `assert` statements**. Individual unit cases are not reported separately by the test runner.
- **Conformance (`./conformance_runner/runnable_conformance conformance`):** **1 conformance suite**, **34 test cases**, 34/34 passed.
- **Fuzz (`./fuzz/runnable_fuzz 10000 1 fuzz/corpus.txt`):** **10,000 generated cases**, of which 3 compiled and 2 completed; 0 crashes and 0 slow cases.
- **Additional fuzz run with a temporary corpus of the 34 separated conformance scripts:** **10,000 generated cases**, of which 347 compiled and 234 completed; 0 crashes and 0 slow cases.

The stripped `--release --opt z --lto full --strip-blame` size after the error-message changes (`db8a93b`) remains 280,752 B.

## 10. Current-Syntax Fuzzer

The external fuzzer in `fuzz/` is separate from the shipped engine and deterministic for a given seed and corpus. `fuzz/corpus.txt` contains all 34 conformance scripts and one additional Unicode and capability-import script, separated by lines containing `////`. Valid bindings use `let`; `const` is covered as rejected syntax.

Commands, run from the repository root with Blood `0.0.28`:

```sh
(cd fuzz && blood build --release)
./fuzz/runnable_fuzz 10000 1 fuzz/corpus.txt
./fuzz/runnable_fuzz 50000 1 fuzz/corpus.txt
./fuzz/runnable_fuzz replay 1 fuzz/corpus.txt
```

| Cases (first seed 1) | Before: compiled | Before: completed | After: compiled | After: completed |
|---|---:|---:|---:|---:|
| 10,000 | 3 (0.03%) | 2 (0.02%) | 9,496 (94.96%) | 9,091 (90.91%) |
| 50,000 | 10 (0.02%) | 5 (0.01%) | 47,595 (95.19%) | 45,602 (91.20%) |

Both updated runs finished with no crashes, invariant failures, or slow cases. The fuzzer checks retained results across GC and reuses each VM after running a case. Dedicated checks verify that step, memory, and call-depth limits raise the expected terminal errors and that the VM remains usable afterward.

The stripped `--release --opt z --lto full --strip-blame` build of `min_host_with_final` remains 280,752 B.


---

## 11. Host Bindings and Import Foundations (`host-bindings` vs `pre-host-baseline`)

Measured against `pre-host-baseline` (`acedb35`) on Blood `0.0.28 (#de7e0ab5)` with external harnesses under `/workspace/runnable-lang02/` (outside the shipped engine).

### 11.1 Binary Size (Stripped)

| Artifact | Flags | Baseline (`pre-host-baseline`) | `host-bindings` | Delta vs baseline | Incremental vs `min_host_without` (59,568 B) | Alternative vs `host-plain` (75,952 B) |
|---|---|---:|---:|---:|---:|---:|
| `min_host_with_final` (plain eval host) | `--release --opt z --lto full --strip-blame` | 280,752 B | **280,752 B** | **+0 B** | **221,184 B (216.0 KiB)** | 204,800 B (200.0 KiB) |
| `min_host_with_bindings` (exercises `compile_with`, `Bindings`, `namespace`, `host_fn`, `run_with`) | `--release --opt z --lto full --strip-blame` | — | **288,944 B** | **+8,192 B (+8.0 KiB)** | **229,376 B (224.0 KiB)** | 212,992 B (208.0 KiB) |
| `cli` | `--release --opt z --lto full --strip-blame` | — | 293,120 B | — | — | — |
| `min_host_with_final` | `--release` | — | 526,664 B | — | — | — |
| `min_host_with_bindings` | `--release` | — | 543,048 B | +16,384 B vs plain | — | — |

**Unstripped symbol-level delta (`--release --opt z --lto full --symbols`):** Total `runnable_runnable` code symbols grew by only **+587 B** net (`99,943 B → 100,530 B`; new helpers: `Compiler.use_host_binding` 442 B, `Compiler.env_has` 185 B, `remap_entry_slot` 65 B, offset by removing `OP_IMPORT`, `vm.mounted`, `Vm.mount`, `KwFrom`, `KwAs`). The remaining stripped delta in `min_host_with_bindings` (+8 KiB page-aligned) comes from instantiating `Bindings` / `Vm.namespace` / `Vm.run_with` + the custom `Host` layer in the host binary.

### 11.2 Sparse Binding Resolution Scenarios (5-Run Medians, ns/iter)

Comparing sparse per-run injection (populating `Bindings` from `prog.bindings`) against naive full-environment injection (populating all `N` declared names):

| Scenario (declared/used) | `--release` compile | `--release` cold | `--release` warm sparse | `--release` warm full | `--opt z` compile | `--opt z` cold | `--opt z` warm sparse | `--opt z` warm full |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `0/0` | 384 ns | 679 ns | **110 ns** | 88 ns | 499 ns | 844 ns | **166 ns** | 142 ns |
| `5/3` | 1,080 ns | 1,736 ns | **218 ns** | 263 ns | 1,873 ns | 2,778 ns | **387 ns** | 467 ns |
| `20/3` | 1,683 ns | 2,255 ns | **223 ns** | 833 ns | 2,573 ns | 3,523 ns | **380 ns** | 1,231 ns |
| `100/3` | 17,465 ns | 19,418 ns | **225 ns** | 16,325 ns | 23,757 ns | 25,701 ns | **453 ns** | 22,547 ns |
| `100/50` | 36,852 ns | 48,049 ns | **10,042 ns** | 26,420 ns | 50,458 ns | 67,109 ns | **14,407 ns** | 35,204 ns |
| `500/5` | 313,716 ns | 317,291 ns | **407 ns** | 308,485 ns | 454,162 ns | 447,308 ns | **685 ns** | 447,880 ns |

At `500/5`, sparse warm execution is **407 ns** (`--release`) / **685 ns** (`--opt z`) — **758× faster** (`--release`) and **654× faster** (`--opt z`) than injecting all 500 names.

### 11.3 Binding Access, Closures, Native Calls, Imports, and Memory (5-Run Medians)

| Benchmark | `--release` | `--opt z` | Notes |
|---|---:|---:|---|
| Local variable read (1,000 reads/run) | 99,104 ns | 164,772 ns | Baseline `OP_GET_LOCAL` |
| Host binding read (1,000 reads/run) | **99,647 ns** | **163,957 ns** | Parity with local variable (same opcode) |
| Host binding via closure (1,000 calls/run) | 133,056 ns | 205,864 ns | Snapshot capture via `OP_GET_CAPTURE` |
| Direct native fn binding `send(1)` (1,000 calls) | 144,426 ns | 219,199 ns | Direct `HostFn` in parameter slot |
| Namespace method `mail.send(1)` (1,000 calls) | 165,512 ns | 238,055 ns | Ordinary object property lookup + call |
| Extracted method `let s = mail.send; s(1)` (1,000 calls) | **138,964 ns** | **217,173 ns** | Same speed as direct native fn |
| Short import `import mail;` (compile / warm) | 489 ns / 168 ns | 804 ns / 238 ns | 1-segment path |
| Qualified import `import integrations/mail as m;` (compile / warm) | 629 ns / 292 ns | 1,044 ns / 322 ns | Multi-segment path + contextual `as` |
| Memory across 1,000 runs (`import mail` + closure + binding) | base 148 B → run1 492 B → run100 9,996 B → run1000 96,396 B → **after GC 56 B** | identical | 100% of per-run closures/bindings reclaimed (56 B = retained `mail` namespace) |

### 11.4 No-Binding Regression Check (`pass_bench`, 5-Run Medians vs `pre-host-baseline`)

| Benchmark | `--release` Baseline | `--release` `host-bindings` | `--opt z` Baseline | `--opt z` `host-bindings` |
|---|---:|---:|---:|---:|
| `compile_1000` | 3.94 ms | 4.02 ms | 7.47 ms | 7.44 ms |
| `cold_eval_500` | 4.19 ms | 4.17 ms | 6.37 ms | 6.43 ms |
| `warm_run_1000` | 3.19 ms | 3.20 ms | 3.98 ms | 4.06 ms |
| `empty_run_2000` | 0.09 ms | 0.10 ms | 0.13 ms | 0.16 ms |
| `fn_call_50k` | 7.17 ms | 7.59 ms | 12.12 ms | 12.08 ms |
| `host_call_10k` | 1.33 ms | 1.38 ms | 2.03 ms | 2.08 ms |
| `prop_rw_50k` | 7.44 ms | 7.68 ms | 11.18 ms | 11.08 ms |
| `arr_iter_50k` | 6.82 ms | 6.96 ms | 10.76 ms | 10.62 ms |
| `closure_20k` | 3.76 ms | 3.84 ms | 5.95 ms | 6.18 ms |
| `collection_hof_100` | 1.96 ms | 2.03 ms | 3.37 ms | 3.48 ms |
| `str_ops_500` | 0.82 ms | 0.84 ms | 1.03 ms | 1.02 ms |
| `json_rt_500` | 0.64 ms | 0.65 ms | 0.88 ms | 0.89 ms |
| `vm_lifecycle_2000` | 0.50 ms | 0.49 ms | 0.71 ms | 0.70 ms |

### 11.5 Verification Counts (`host-bindings`)

- **Unit tests (`cd runnable && blood test`):** **16 unit test suites**, 16/16 passed (includes new Suite 15 for all 6 API examples, sparse 500/5, read-only, snapshot closures, contextual `as`/`from`, and Suite 16 for negative compile/runtime/authorization tests).
- **Conformance (`runnable_conformance conformance`):** **1 conformance suite**, **34 test cases**, 34/34 passed.
- **Fuzzer (updated for new `import ...;` syntax & host bindings, seed 1):**
  - 10,000 cases: **9,471 compiled (94.71%)**, **9,087 completed (90.87%)**, 0 crashes, 0 slow cases.
  - 50,000 cases: **47,477 compiled (94.95%)**, **45,597 completed (91.19%)**, 0 crashes, 0 slow cases.

---

## 12. Binding Validation Follow-up (`fec254a` → sorted compile-time validation)

Values are medians of 5 interleaved before/after runs of the same external harness, `/workspace/runnable-lang02/bindings_bench/`, in nanoseconds per iteration. Each cell shows **before → after**. "Warm sparse" supplies only `prog.bindings`; "warm full" supplies every declared name. Section 11 retains the original measurements.

### 12.1 Binary Size (Stripped)

| Artifact | Flags | Before | After | Delta | vs `min_host_without` (59,568 B) | vs `host-plain` (75,952 B) |
|---|---|---:|---:|---:|---:|---:|
| `min_host_with_final` | `--release --opt z --lto full --strip-blame` | 280,752 B | 280,752 B | +0 B | 221,184 B (216 KiB) | 204,800 B (200 KiB) |
| `min_host_with_bindings` | `--release --opt z --lto full --strip-blame` | 288,944 B | 293,040 B | +4,096 B | 233,472 B (228 KiB) | 217,088 B (212 KiB) |
| `min_host_with_final` | `--release` | 526,664 B | 526,664 B | +0 B | — | — |
| `min_host_with_bindings` | `--release` | 543,048 B | 551,240 B | +8,192 B | — | — |

An experimental compile-time alternative using `std.Set` measured **280,752 B** for `min_host_with_final` and **293,040 B** for `min_host_with_bindings` under the size-optimized flags, identical to sorting. In three `--release` runs, compiling 500/5 took a median of 14,090 ns with sorting and 15,094 ns with the set; compiling 5/3 took 1,114 ns and 1,991 ns respectively. Sorting was kept.

### 12.2 Sparse and Full Binding Scenarios

| Build | Available/used | Compile | Cold | Warm sparse | Warm full |
|---|---|---:|---:|---:|---:|
| release | 0/0 | 398 → 354 | 730 → 613 | 116 → 108 | 88 → 88 |
| release | 5/3 | 1125 → 1156 | 1741 → 1821 | 243 → 218 | 273 → 325 |
| release | 20/3 | 1634 → 2006 | 2269 → 2815 | 237 → 209 | 781 → 396 |
| release | 100/3 | 16929 → 5301 | 19415 → 5867 | 258 → 206 | 15704 → 1289 |
| release | 100/50 | 36352 → 19548 | 51326 → 27483 | 10622 → 6033 | 27547 → 10789 |
| release | 500/5 | 347689 → 16031 | 313281 → 15534 | 405 → 390 | 309032 → 5919 |
| opt-z | 0/0 | 559 → 521 | 983 → 1061 | 173 → 178 | 145 → 144 |
| opt-z | 5/3 | 1891 → 1975 | 2806 → 3001 | 400 → 391 | 574 → 424 |
| opt-z | 20/3 | 3408 → 2791 | 4240 → 3974 | 604 → 469 | 1691 → 870 |
| opt-z | 100/3 | 24825 → 6925 | 26065 → 8219 | 655 → 397 | 22872 → 2279 |
| opt-z | 100/50 | 58997 → 29691 | 83490 → 39020 | 18211 → 9004 | 39830 → 14029 |
| opt-z | 500/5 | 508544 → 19246 | 507916 → 22047 | 855 → 746 | 450882 → 9653 |

The 500/5 case improved most: `--release` compile went from 347,689 ns to 16,031 ns, and warm full execution from 309,032 ns to 5,919 ns. Some small environments compile slightly slower because of sorting overhead. Runtime lookup is linear in the supplied entries for each required name; it does not build an index.

### 12.3 Verification

- **Unit tests:** 16/16 suites passed.
- **Conformance:** 1 suite, 34/34 cases passed.
- **Fuzzer:** 10,000 cases, seed 1: 9,471 compiled (94.71%), 9,087 completed (90.87%), 0 crashes, 0 slow cases.

---

## 13. Memory for 10,000 requests with 100 host bindings (`mem-10k`, engine unchanged at `2d79cd7`)

External harness: `/workspace/runnable-lang02/mem10k/`. Blood 0.0.28. Memory figures were identical for stripped `--release --opt z --lto full --strip-blame` and `--release`; times differ and are labelled.

The handler is a CMS/Runway-style script: `import cms;`, a helper function, a closure capturing `site`, one `cms.log` call, and a response object. It is compiled with 100 declared host binding names. The 5-binding variant references `article`, `user`, `req`, `site` and `views`. The 50-binding variant also sums `b5` through `b49`.

Each VM's binding values are created once on that VM: a request object with 10 string fields, a user object, an article object, `site`, 50 numbers, 30 strings, 15 native functions, and the `cms` namespace. Each request builds a fresh `Bindings` with all 100 names plus the `cms` dependency. The heavy variant adds 400 temporary objects with ~100-byte strings.

Compiled program bytes (sum of `Proto.byte_size` plus import and binding name text):

| Variant | Program bytes | Heavy program bytes | Referenced bindings |
|---|---:|---:|---:|
| 5 used | 1,013 | 1,309 | 5 |
| 50 used | 1,303 | 1,615 | 50 |

All checked outputs matched the expected JSON (`bad=0`).

RSS is `RssAnon`. VmData is reported separately. VM-accounted bytes are `vm.memory_used()`.

### 13.1 GC threshold

Default `max_memory_bytes` is 1,048,576. Automatic collection runs only when accounted memory is at least `cap - cap/4` = **786,432 B (768 KiB)** and at least the post-collection `gc_at`. A heavy sequential probe peaked at 779,353 B between requests and collected about every 4 requests, consistent with that threshold. The threshold is a fraction of the cap, not a fixed 768 KiB if the cap changes.

### 13.2 Sequential: one VM, same Program, 10,000 `run_with` calls

| Used | Sample | VM-accounted B | RssAnon KB | VmData KB | GC cycles |
|---|---|---:|---:|---:|---:|
| 5 | start | 3,557 | 172 | 1,824 | 0 |
| 5 | 500 | 509,073 | 828 | 2,428 | 0 |
| 5 | 1,000 | 231,319 | 1,268 | 3,000 | 1 |
| 5 | 5,000 | 352,399 | 1,288 | 3,140 | 6 |
| 5 | 10,000 | 699,495 | 1,288 | 3,140 | 12 |
| 5 | after explicit gc | 884 | 1,288 | 3,140 | 13 |
| 50 | 10,000 | 698,878 | 1,436 | 3,140 | 12 |
| 50 | after explicit gc | 884 | 1,436 | 3,140 | 13 |

Peak VM-accounted memory was 786,269 B (5 used) and 786,708 B (50 used). About 1,009 B of VM-accounted garbage is left per normal request. RSS reaches a steady ~1.3–1.4 MB and does not fall after GC. Time per request, opt-z: 4,898 ns (5 used) and 18,007 ns (50 used). Release: 3,512 ns and 14,024 ns.

### 13.3 Concurrent: 10,000 VMs, one request each, isolated processes

| Case | RssAnon KB | VmData KB | Per-VM RSS B | Per-VM VmData B | VM-accounted per VM | After explicit gc, accounted per VM | After gc, RssAnon KB |
|---|---:|---:|---:|---:|---:|---:|---:|
| 10,000 idle VMs | 5,968 | 16,064 | 593 | 1,458 | 0 | — | — |
| 5 used, one request | 81,056 | 85,892 | 8,282 from process start | — | 5,582 | 884 | 84,992 |
| 50 used, one request | 99,132 | 103,900 | 10,134 from process start | — | 5,742 | 884 | 103,068 |
| heavy, 5 used | 3,057,088 | 3,446,956 | ~312,434 above idle baseline | — | 198,490 | 884 | 2,670,164 |
| heavy, 50 used | 3,074,132 | 3,463,992 | ~314,179 above idle baseline | — | 198,666 | 884 | 2,687,172 |

10,000 concurrent normal VMs use about 81–99 MB RSS, inside the estimated 100–150 MB. The heavy request leaves about 193 KB of VM-accounted temporary data per VM (198,490 − 5,582), more than the ~50 KB sketch, and about 3.06 GB RSS for 10,000 VMs. No automatic GC ran (`gc_total=0`) because each VM stayed far below 768 KiB. Explicit `vm.gc()` drops accounted memory to 884 B per VM, but RSS falls only partly for the heavy case and not for the normal case, because the allocator keeps freed pages.

Breakdown for one VM, 5 used, after one normal request:

| Stage | VM-accounted B |
|---|---:|
| Empty VM | 0 |
| After creating binding values on the VM | 3,557 |
| After one request | 5,582 |
| After explicit gc | 884 |
| Compiled program bytes | 1,013 |

The request adds 2,025 B, which includes the program clone (about 1,013 B) plus the response object, closures and temporaries. Stacks, frames, the VM struct, spare capacity and allocator overhead are not separately visible; together they are the gap between per-VM RSS (~8.3 KB) and VM-accounted memory (5,582 B), about 2.7 KB, of which an idle VM is about 0.6 KB RSS.

Host-held binding values are not GC roots. After an explicit `vm.gc()` between requests, rerunning the same VM with the same host values failed with `cannot call method 'log' on this value`. Automatic GC during a request still sees those values on the stack, so they survive collections that happen while the request runs.

### 13.4 Bindings host overhead

| Measurement | opt-z | release |
|---|---:|---:|
| Build one 100-entry `Bindings` | 775 ns | 917 ns |
| Clone the 100 name strings | 347 ns | 520 ns |
| VmData per kept `Bindings` (10,000 kept) | 5,416 B | 5,416 B |
| RSS per kept `Bindings` | 5,394 B | 5,394 B |

Name text is 303 B. A `LD_PRELOAD` malloc counter attributed about 7 allocation calls per `Bindings` (69,974 extra calls for 10,000 bindings). The estimate of about 4 KB plus name strings is close; measured retained allocator cost is about 5.4 KB, outside the VM cap.


---

## 14. Host-Value Lifetime & Memory Investigation (`host-lifetime`)

All binary sizes are measured with `blood build --release --opt z --lto full --strip-blame` + `strip`, incremental over `min_host_without` (59,568 B). Benchmarks were built with `--release` in the external workspace `/workspace/runnable-lang02/`.

### 14.1 Incremental Binary Size Deltas

| Step | `min_host_with_final` (stripped) | File Δ | `.text` | Incremental vs `min_host_without` | `min_host_with_bindings` (stripped) | File Δ | `.text` | Incremental vs `min_host_without` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (`2d79cd7`) | 280,752 B | — | — | 221,184 B (216.0 KiB) | 293,040 B | — | — | 233,472 B (228.0 KiB) |
| + Part 1: Scoped rooting (`Scope`) | 280,752 B | +0 B | 268,584 B | 221,184 B (216.0 KiB) | 297,136 B | +4,096 B | 282,544 B | 237,568 B (232.0 KiB) |
| + Part 2: Stale-ref protection (`(u32,u32)` + gens) | 284,848 B | +4,096 B | 270,088 B (+1,504 B) | 225,280 B (220.0 KiB) | 297,136 B | +0 B | 283,856 B (+1,312 B) | 237,568 B (232.0 KiB) |
| + GC stress toggle (`Vm.set_gc_stress`) | 284,848 B | **+0 B** | 270,168 B (+80 B) | 225,280 B (220.0 KiB) | 297,136 B | **+0 B** | 283,872 B (+16 B) | 237,568 B (232.0 KiB) |
| + `run_entry` `maybe_gc()` fix (final) | **284,848 B** | **+0 B** | 270,200 B (+32 B) | **225,280 B (220.0 KiB)** | **297,136 B** | **+0 B** | 283,792 B (-80 B) | **237,568 B (232.0 KiB)** |

*GC stress status:* `Vm.set_gc_stress` compiles at **+0 B** stripped file size (+16 B `.text` on bindings host, +80 B `.text` on plain host; LLVM does not fold a mutable struct field branch without whole-program field analysis).

### 14.2 Value Sizes, Heap-Slot Overhead, and Idle VM Memory

| Type / Metric | Before | After | Delta |
|---|---:|---:|---:|
| `Value` (`size_of`) | 16 B | **16 B** | **+0 B** |
| `Handle` (`size_of`) | 24 B | 24 B | +0 B |
| `HostVal` wrapper alternative (measured prototype) | — | 32 B | +16 B (rejected) |
| Heap-slot generation table overhead | 0 B | **+4 B / allocated slot** | +4 B/slot (0 B idle) |
| `Scope` root accounting | — | 16 B / rooted heap `Value` | refunded on `exit_scope` |
| Idle VM RSS (10,000 idle VMs: 5,932 KiB delta RSS) | ~593 B/VM | **~607 B/VM** | ~+14 B/VM |

### 14.3 Collection Strategies (Single VM, 500 VMs, and Tiny Script)

**A. Single VM, 2 waves × 10,000 allocating requests (~2.5 KiB/req, 12 objects + strings):**

| Strategy | Wave 1 (µs) | Wave 2 (µs) | Throughput | Peak VM-accounted | End VM-accounted | GC cycles (W1) | RSS after W1 | RSS after W2 | HWM RSS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Threshold-only (75% = 768 KiB) | 74,019 | 83,658 | 135,100 req/s | 786,003 B | 538,521 B | 75 | 3,572 KiB | 3,572 KiB | 3,572 KiB |
| Conditional (`>= 128 KiB`) | 71,877 | 79,921 | 139,126 req/s | 136,649 B | 71,815 B | 452 | 2,692 KiB | 2,692 KiB | 2,692 KiB |
| Conditional (`>= 64 KiB`) | 80,648 | 72,396 | 123,995 req/s | 71,335 B | 36,211 B | 901 | 2,716 KiB | 2,716 KiB | 2,716 KiB |
| Conditional (`>= 32 KiB`) | 74,748 | 69,383 | 133,782 req/s | 36,211 B | 24,343 B | 1,666 | 2,528 KiB | 2,528 KiB | 2,528 KiB |
| Unconditional `vm.gc()` | 71,406 | 71,606 | 140,044 req/s | 6,541 B | 0 B | 10,000 | 2,532 KiB | 2,532 KiB | 2,532 KiB |

**B. 500 warm VMs, 2 waves × 100 allocating requests/VM (100,000 total invocations; idle RSS ~2.7–2.8 MiB):**

| Strategy | Wave 0 VM-accounted | Wave 1 VM-accounted | Wave 0 RSS | Wave 1 RSS | HWM RSS | Elapsed | Throughput |
|---|---:|---:|---:|---:|---:|---:|---:|
| Threshold-only (768 KiB) | 219,305 KiB | 54,851 KiB | 376,284 KiB (367 MiB) | 623,180 KiB (609 MiB) | 609 MiB | 2,173 ms | 46,019 req/s |
| Conditional (`>= 64 KiB`) | 22,127 KiB | 11,163 KiB | 62,432 KiB (61 MiB) | **62,432 KiB (61 MiB)** | **61 MiB** | 1,430 ms | 69,930 req/s |
| Unconditional `vm.gc()` | 0 KiB | 0 KiB | 8,208 KiB (8.0 MiB) | **8,208 KiB (8.0 MiB)** | **8.0 MiB** | **704 ms** | **142,045 req/s** |

**C. Tiny / zero-alloc script (`x + 1;`, 100,000 invocations on 1 VM):**

| Strategy | Total (µs) | Per invocation | Throughput |
|---|---:|---:|---:|
| Threshold-only (768 KiB) | 13,740 | 0.137 µs | 7.28M req/s |
| Conditional (`>= 64 KiB`) | **12,916** | **0.129 µs** | **7.74M req/s** |
| Unconditional `vm.gc()` | 26,453 | 0.265 µs | 3.78M req/s (2.05× slower) |

### 14.4 Binding Layouts (50,000 Invocations, 100 Declared / 3 Referenced)

| Layout | Pure (`env_3 + env_47 + env_91;`) | Per inv | Speedup vs 100-entry | With `api.echo(...)` | Per inv |
|---|---:|---:|---:|---:|---:|
| 100-entry `Bindings` per call | 173,688 µs | 3.474 µs | 1.0× | 138,776 µs | 2.776 µs |
| Sparse (3 referenced) `Bindings` per call | 12,367 µs | 0.247 µs | **14.0×** | 13,619 µs | 0.272 µs |
| Reusable sparse `Bindings` (in-place update) | 10,752 µs | 0.215 µs | **16.2×** | 12,662 µs | 0.253 µs |
| Zero-binding `vm.run` baseline | 7,593 µs | 0.152 µs | — | 6,000 µs | 0.120 µs |

### 14.5 Compiled-Program Footprint Across 1,000 VMs (1 KiB / 10 KiB / 50 KiB)

| Target | Source B | Compiled `Program` B | Protos | 1,000 idle VMs RSS | +1,000 loaded VMs RSS | Delta RSS (1,000 VMs) | Per-VM RSS | Per-VM accounted | 1,000× load+run |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ~1 KiB | 596 B | 1,309 B | 5 | 3,192 KiB | 8,312 KiB | **5,120 KiB** (5.0 MiB) | 5.12 KiB | 2,081 B | 5 ms |
| ~10 KiB | 5,621 B | 11,931 B | 43 | 3,216 KiB | 34,164 KiB | **30,948 KiB** (30.2 MiB) | 30.95 KiB | 13,921 B | 29 ms |
| ~50 KiB | 28,516 B | 59,301 B | 211 | 3,384 KiB | 136,344 KiB | **132,960 KiB** (129.8 MiB) | 132.96 KiB | 66,669 B | 115 ms |

### 14.6 Verification

- **Unit tests:** **18/18 suites** passed (including all 6 collection windows under GC stress, stale/reused/released/cross-VM rejection across all host APIs, and tight-cap repeated tiny invocations).
- **Conformance:** **1 suite, 34/34 cases** passed.
- **Fuzzer (normal):** **20,000/20,000 cases** (seed 1): 18,979 compiled (94.89%), 18,232 completed (91.16%), 0 crashes, 0 slow cases.
- **Fuzzer (`--gc-stress`):** **20,000/20,000 cases** (seed 1): 18,979 compiled (94.89%), 18,232 completed (91.16%), 0 crashes, 0 slow cases (1 s release).


---

## 15. Blood `0.0.30` Upgrade & Final Lifetime Correctness Pass

Toolchain: `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)` (zero code changes required from `0.0.28`).

### 15.1 Incremental Binary Size Deltas (`--release --opt z --lto full --strip-blame`, stripped)

| Step | Toolchain | `min_host_without` | `min_host_with_final` (inc) | File Δ / `.text` Δ | `min_host_with_bindings` (inc) | File Δ / `.text` Δ |
|---|---|---:|---:|---:|---:|---:|
| Pre-upgrade (`7d83bdc`) | 0.0.28 | 59,568 B | 284,848 B (225,280 B / 220 KiB) | — | 297,136 B (237,568 B / 232 KiB) | — |
| Step 0: Blood `0.0.30` upgrade (`3882d43`) | 0.0.30 | **71,936 B** | **272,640 B** (**200,704 B / 196 KiB**) | -12,208 B total (-24 KiB inc) | **284,928 B** (**212,992 B / 208 KiB**) | -12,208 B total (-24 KiB inc) |
| + Items 1, 3, 4, 5 (mandatory scopes, retirement, 4a/4b/4c, `gc_if_grown`) | 0.0.30 | 71,936 B | 272,640 B (196 KiB) | **+0 B** (+304 B `.text`) | 284,928 B (208 KiB) | **+0 B** (+624 B `.text`) |
| + Item 2 (deterministic 24 B `HostValue`, final) | 0.0.30 | 71,936 B | **272,640 B** (**196 KiB**) | **+0 B** (-272 B `.text`) | **284,928 B** (**208 KiB**) | **+0 B** (+440 B `.text`) |

### 15.2 `pass_bench` Medians (ns, `--release`)

| Workload | `0.0.28` (`7d83bdc`) | `0.0.30` (`3882d43`) | `0.0.30` final (`01d6cec`) | Upgrade Δ | Correctness-pass Δ |
|---|---:|---:|---:|---:|---:|
| `compile_1000` | 4,243,842 | 3,930,104 | 3,856,166 | -7.4% | -1.9% |
| `warm_run_1000` | 3,687,115 | 3,437,542 | 2,718,956 | -6.8% | -20.9% |
| `empty_run_2000` | 122,856 | 120,443 | 118,459 | -2.0% | -1.6% |
| `fn_call_50k` | 7,221,215 | 7,240,979 | 7,205,511 | +0.3% | -0.5% |
| `host_call_10k` | 1,539,318 | 1,365,074 | 1,430,154 | -11.3% | +4.8% (~6 ns/call) |
| `prop_rw_50k` | 7,540,731 | 7,624,160 | 7,648,120 | +1.1% | +0.3% |
| `arr_iter_50k` | 6,928,035 | 6,890,817 | 7,044,788 | -0.5% | +2.2% |
| `closure_20k` | 3,975,150 | 3,990,881 | 3,867,797 | +0.4% | -3.1% |
| `collection_hof_100` | 2,431,889 | 2,005,643 | 2,028,287 | -17.5% | +1.1% |
| `sort_nums_100` | 1,183,884 | 1,002,988 | 1,091,133 | -15.3% | +8.8% |
| `str_ops_500` | 913,907 | 793,434 | 799,078 | -13.2% | +0.7% |
| `gc_cycle_200` | 13,880,633 | 13,908,611 | 14,044,332 | +0.2% | +1.0% |
| `vm_lifecycle_2000` | 575,466 | 562,598 | 535,686 | -2.2% | -4.8% |

### 15.3 Final Verification (Blood `0.0.30`)

- **Unit tests:** **20/20 suites** passed (including mandatory scopes, `root_in_scope` GC accounting on success/failure, `obj_get`/`get` parent-overwrite lifetime, `MAX_LIVE_GEN` slot retirement, deterministic cross-VM rejection, and `gc_if_grown`).
- **Conformance:** **1 suite, 34/34 cases** passed.
- **Fuzzer (normal):** **20,000/20,000 cases** (seed 1: 18,979 compiled, 18,232 completed, 0 slow).
- **Fuzzer (`--gc-stress`):** **20,000/20,000 cases** (seed 1: 18,979 compiled, 18,232 completed, 0 slow).

---

## 16. Scope Hardening Follow-up

Toolchain: Blood `0.0.30`. Binary sizes use `blood build --release --opt z --lto full --strip-blame` followed by `strip`, incremental over `min_host_without` (71,936 B).

### 16.1 Incremental Binary Size

| Step | `min_host_with_final` | `.text` | Incremental vs `min_host_without` | `min_host_with_bindings` | `.text` | Incremental vs `min_host_without` |
|---|---:|---:|---:|---:|---:|---:|
| `main` at `9f798ba` | 272,640 B | 200,652 B | 200,704 B (196 KiB) | 284,928 B | 214,332 B | 212,992 B (208 KiB) |
| + poison on scope misuse, scope required before execution | **272,640 B** | 201,116 B (+464 B) | **200,704 B (196 KiB)** | **284,928 B** | 214,940 B (+608 B) | **212,992 B (208 KiB)** |

`min_host_with_final` previously called `vm.eval("1 + 2;")` without a scope. It now opens a scope (`let sc = vm.enter_scope(); defer vm.exit_scope(move sc)`), which is included in its figures; without it the host prints the missing-scope error.

### 16.2 `pass_bench` (`--release`, 15 interleaved runs, median of per-run minima, ns)

| Workload | `9f798ba` | After | Delta |
|---|---:|---:|---:|
| `compile_1000` | 3,836,897 | 3,862,811 | +0.7% |
| `cold_eval_500` | 5,124,858 | 5,156,043 | +0.6% |
| `warm_run_1000` | 2,607,510 | 2,600,237 | -0.3% |
| `empty_run_2000` | 116,028 | 115,839 | -0.2% |
| `fn_call_50k` | 7,199,412 | 7,123,361 | -1.1% |
| `host_call_10k` | 1,399,205 | 1,393,597 | -0.4% |
| `prop_rw_50k` | 7,558,192 | 7,546,083 | -0.2% |
| `obj_create_10k` | 3,276,766 | 3,206,136 | -2.2% |
| `gc_cycle_200` | 13,955,197 | 13,835,507 | -0.9% |
| `vm_lifecycle_2000` | 560,520 | 567,053 | +1.2% |

The machine was noisy (individual runs varied by up to 2x), so medians of raw samples swung by several percent in both directions; per-run minima were stable. Both builds ran the same benchmark source, with `vm_lifecycle_2000` updated to open a scope per VM because execution now requires one. No consistent regression; the entry-point scope check is one comparison per call.

### 16.3 Verification

- **Unit tests:** **21/21 suites** passed (new suite: scope misuse poisons without trapping, out-of-order and wrong-owner, cleared roots and refunded accounting, later calls fail, execution without a scope rejected before host side effects).
- **Conformance:** **1 suite, 34/34 cases** passed.
- **Fuzzer (normal):** **20,000/20,000 cases** (seed 1: 18,979 compiled, 18,232 completed, 0 slow).
- **Fuzzer (`--gc-stress`):** **20,000/20,000 cases** (seed 1: 18,979 compiled, 18,232 completed, 0 slow).


---

## 8. Native Resources Benchmark & Size Delta (`native-resources` vs `30cf637`, Blood `0.0.30`)

All size builds use identical flags (`--release --opt z --lto full --strip-blame`, stripped) on Blood `0.0.30` (`#b47e811c`). Incremental sizes are relative to `min_host_without` (`71,936 B`). Benchmarks run under `--release` outside the shipped binary (7 timed runs after 1 warmup).

### Binary size & layout

| Target | Stripped (before `30cf637`) | Stripped (after) | Stripped delta | Incremental vs `min_host_without` | `.text` (before) | `.text` (after) | `.text` delta |
|---|---:|---:|---:|---:|---:|---:|---:|
| `host_plain` | 272,640 B | **276,736 B** | **+4,096 B (+4.0 KiB)** | 204,800 B (200.0 KiB) | 258,844 B | **263,908 B** | **+5,064 B** |
| `host_bind` | 284,928 B | **289,024 B** | **+4,096 B (+4.0 KiB)** | 217,088 B (212.0 KiB) | 272,796 B | **277,276 B** | **+4,480 B** |
| `host_native` | — | **313,600 B** | **+24,576 B vs `host_bind`** | 241,664 B (236.0 KiB) | — | **298,548 B** | **+21,272 B vs `host_bind`** |

- `Value`: **16 B** (unchanged) · `HostValue`: **24 B** (unchanged) · `NativeSlot`: **16 B** + 4 B `u32` generation (`NATIVE_SLOT_COST = 24 B` VM-accounted heap; **40 B** with active scope root entry vs **390 B** for a 3-method ordinary namespace object).

### Runtime & fair 3-way chaining comparison (7 runs, min / median / max)

| Workload | Before `30cf637` (min / med / max) | After `native-resources` (min / med / max) | Notes |
|---|---:|---:|---|
| `prop_rw_50k` (ordinary objects) | 10.82 / **11.43** / 11.76 ms | 10.88 / **11.02** / 11.24 ms | **0% overhead** (-3.6% within noise) |
| `collections_2k` (array map/filter) | 1.69 / **1.77** / 2.53 ms | 1.67 / **1.79** / 2.21 ms | **~0% overhead** (+1.3% within noise) |
| `host_call_10k` (`Host.call`) | 1.68 / **1.70** / 2.18 ms | 1.67 / **1.68** / 1.69 ms | **0% overhead** (-1.4% within noise) |
| `native_get_10k` | — | 1.50 / **1.51** / 1.52 ms | ~151 ns/op |
| `native_set_10k` | — | 1.42 / **1.42** / 1.43 ms | ~142 ns/op |
| `native_call_10k` | — | 1.88 / **1.88** / 2.02 ms | ~188 ns/op |
| `chain_native_5k` (`call.recv`) | — | 1.77 / **1.80** / 1.92 ms | **1.44× faster** than cached object; setup 40 B; 0 extra chain allocs; 0 GC |
| `chain_obj_cached_5k` (cached object) | 2.48 / **2.66** / 3.26 ms | 2.55 / **2.59** / 3.37 ms | setup 390 B; 0 extra chain allocs; 0 GC |
| `chain_obj_alloc_5k` (rebuilt object) | 4.60 / **6.59** / 9.12 ms | 4.40 / **4.50** / 8.66 ms | **2.50× slower** than native; +6.74 MB extra VM allocs; 1 GC cycle |

All three chaining benchmarks assert identical final host state (`status == 201`, `headers == 5000`, `body_len == 2`). Both `chain_native_5k` and `chain_obj_cached_5k` incur the exact same `2,765,600 B` VM string-literal allocation across 35,000 chains and **0 B** of chaining-wrapper allocation.


---

## Increment 1 — Transparent Suspension (Blood `0.0.30`)

Measured side-by-side against `main` (`63a4bad`) with identical harnesses, flags, and 7 interleaved runs (49 samples per workload).

### Binary size (`--release --opt z --lto full --strip-blame` + `strip`, vs `min_host_without` 71,936 B)

| Binary | `main` (`63a4bad`) | Increment 1 (`suspension`) | Stripped Delta | `.text` Delta | Incremental vs `min_host_without` |
|---|---:|---:|---:|---:|---:|
| `host_plain` | 276,736 B (`.text`: 206,332) | 276,736 B (`.text`: 207,132) | **+0 B** | +800 B | 200.0 KiB |
| `host_bind` | 289,024 B (`.text`: 219,420) | 289,024 B (`.text`: 220,140) | **+0 B** | +720 B | 212.0 KiB |
| `host_native` | 313,600 B (`.text`: 239,852) | 313,600 B (`.text`: 240,380) | **+0 B** | +528 B | 236.0 KiB |
| `host_suspend` | — | **293,120 B** (`.text`: 223,660) | **+4.0 KiB** vs `host_bind` | +4,240 B | **216.0 KiB** |

### Synchronous path overhead (median of 49 interleaved samples)

| Workload | `--opt z` `main` | `--opt z` Inc 1 (Delta) | `--release` `main` | `--release` Inc 1 (Delta) |
|---|---:|---:|---:|---:|
| `prop_rw_50k` | 19.27 ms | 19.01 ms (-1.4%) | 11.43 ms | 11.33 ms (-0.9%) |
| `collections_2k` | 3.04 ms | 3.01 ms (-1.0%) | 1.84 ms | 1.80 ms (-2.1%) |
| `host_call_10k` | 2.52 ms | 2.51 ms (-0.5%) | 1.77 ms | 1.70 ms (-4.0%) |
| `native_get_10k` | 2.39 ms | 2.43 ms (+1.8%) | 1.52 ms | 1.52 ms (-0.4%) |
| `native_set_10k` | 2.18 ms | 2.20 ms (+1.0%) | 1.44 ms | 1.44 ms (-0.2%) |
| `native_call_10k` | 2.97 ms | 3.02 ms (+1.7%) | 1.98 ms | 2.09 ms (+5.6%) |
| `chain_native_5k` | 2.72 ms | 2.81 ms (+3.3%) | 1.95 ms | 2.06 ms (+5.8%) |


### Memory & allocations (Increment 1 standalone, fresh-process `mem_probe`)

- `size_of<Vm>()`: **880 B** (vs 816 B on `main`, +64 B inline).
- Suspension-specific heap allocations: **0 B** (`PendingSuspend` is inline on `Vm`).

| Scenario | Count | VM-Accounted / VM | Process `VmRSS` Delta | `VmRSS` / VM |
|---|---:|---:|---:|---:|
| Empty `Vm.new` | 10,000 | 0 B | 8,700 KiB | **891 B** |
| Minimal suspended (`http.get`) | 10,000 | **374 B** | **36,528 KiB** (~35.7 MiB) | **3.74 KiB** |
| Rich suspended (array + obj + closure) | 1,000 | **1,262 B** | 5,160 KiB | **5.28 KiB** |

### Verification
- Unit tests: **35/35** workspace suites pass.
- Conformance: **34/34** pass.
- Fuzzer: **20,000** normal + **20,000** `--gc-stress` cases pass (0 slow/failures).

---

## Increment 2 — Native-to-Script Callbacks (Blood `0.0.30`)

Measured side-by-side against `main` (`d4229ca`, with Increment 1 merged) using identical harnesses, flags, and 7 interleaved runs (49 samples per workload).

### Binary size (`--release --opt z --lto full --strip-blame` + `strip`, vs `min_host_without` 71,936 B)

| Binary | `main` (`d4229ca`, Inc 1) | Increment 2 (`native-callbacks`) | Stripped Delta vs `main` | `.text` Delta vs `main` | Incremental vs `min_host_without` |
|---|---:|---:|---:|---:|---:|
| `host_plain` | 276,736 B (`.text`: 207,148) | **284,928 B** (`.text`: 214,492) | +8.0 KiB | +7,344 B | 208.0 KiB |
| `host_bind` | 289,024 B (`.text`: 220,156) | **297,216 B** (`.text`: 227,772) | +8.0 KiB | +7,616 B | 220.0 KiB |
| `host_native` | 313,600 B (`.text`: 240,396) | **321,792 B** (`.text`: 248,556) | +8.0 KiB | +8,160 B | 244.0 KiB |
| `host_suspend` | 293,120 B (`.text`: 223,692) | **301,312 B** (`.text`: 231,500) | +8.0 KiB | +7,808 B | 224.0 KiB |
| `host_full` | — | **305,408 B** (`.text`: 233,548) | **+12.0 KiB** vs `host_suspend` (+16.0 KiB vs `host_bind`) | +9,856 B vs `host_suspend` | **228.0 KiB** |

- Unified `PendingState` + stack staging reduced `size_of<Vm>()` by **-56 B** (960 B → **904 B**, only +24 B over Increment 1's 880 B).
- Dropping `.HostFn` callback targets saves only **464 B** of `.text` (0 B stripped), so `.HostFn` targets are retained for callback transparency.

### Synchronous path overhead (median of 49 interleaved samples vs `main` `d4229ca`)

| Workload | `--opt z` `main` | `--opt z` Inc 2 (Delta) | `--release` `main` | `--release` Inc 2 (Delta) |
|---|---:|---:|---:|---:|
| `prop_rw_50k` | 19.42 ms | 19.43 ms (+0.06%) | 11.29 ms | 11.65 ms (+3.17%) |
| `collections_2k` | 3.01 ms | 3.04 ms (+0.92%) | 1.79 ms | 1.83 ms (+1.80%) |
| `host_call_10k` | 2.52 ms | 2.49 ms (-1.16%) | 1.70 ms | 1.70 ms (-0.54%) |
| `chain_obj_cached_5k` | 3.50 ms | 3.50 ms (-0.03%) | 2.77 ms | 2.70 ms (-2.53%) |
| `chain_obj_alloc_5k` | 7.09 ms | 6.96 ms (-1.84%) | 5.84 ms | 5.09 ms (-12.79%) |
| `native_get_10k` | 2.42 ms | 2.41 ms (-0.45%) | 1.53 ms | 1.46 ms (-4.67%) |
| `native_set_10k` | 2.19 ms | 2.19 ms (+0.17%) | 1.43 ms | 1.44 ms (+0.75%) |
| `native_call_10k` | 3.06 ms | 3.08 ms (+0.72%) | 2.10 ms | 2.15 ms (+2.45%) |
| `chain_native_5k` | 2.83 ms | 2.93 ms (+3.43%) | 2.08 ms | 2.13 ms (+2.70%) |

### Suspension, cancellation, and callback micro-benchmarks (median of 7 runs)

| Benchmark (10,000 iters unless noted) | `--opt z` | `--release` | Per-op (`--release`) |
|---|---:|---:|---:|
| `suspend_resume_10k` | 2.76 ms | **1.99 ms** | **199 ns** |
| `cancel_10k` | 7.21 ms | **4.57 ms** | **457 ns** |
| `cb_sync_hit_10k` | 2.56 ms | **1.69 ms** | **169 ns** |
| `cb_sync_miss_10k` | 3.92 ms | **2.55 ms** | **255 ns** (+86 ns vs hit) |
| `cb_async_10k` | 4.89 ms | **3.38 ms** | **338 ns** |
| `recover_ok_20k` | 4.01 ms | **2.30 ms** | **115 ns** |
| `recover_fail_20k` | 5.13 ms | **3.10 ms** | **155 ns** |

### Memory & scalability (`Vm` size = 904 B vs 880 B on `main` Inc 1; fresh-process `mem_probe`)

| Scenario | Count | VM-Accounted / VM | Process `VmRSS` Delta | `VmRSS` / VM |
|---|---:|---:|---:|---:|
| Empty `Vm.new` | 10,000 | 0 B | **9,000 KiB** | **922 B** |
| Minimal suspended (`http.get`) | 10,000 | **374 B** (349 B post-GC, 55 B post-cancel) | **37,004 KiB** (~36.1 MiB) | **3.79 KiB** |
| Rich suspended (array + obj + closure) | 1,000 | **1,262 B** (1,187 B post-GC) | **5,184 KiB** | **5.31 KiB** |
| Suspended callback (`cache.remember`) | 1,000 | **762 B** (712 B post-GC, 116 B post-cancel) | **4,248 KiB** | **4.35 KiB** |

- Resuming all 10,000 minimal suspended VMs to completion: **11 ms** (`--release`, 1.16 µs/VM) / **12 ms** (`--opt z`, 1.27 µs/VM).
- Suspension and callback staging allocate **0 B** on the VM heap (`PendingState` is inline; callback args are staged on `vm.stack`; `native_conts` stays at capacity 0 when unused).

### Verification
- Unit tests: **43/43** workspace suites pass (including forced-GC tests, collection host-function callbacks, and 3-level nested `HostFn` callbacks).
- Conformance: **34/34** pass.
- Fuzzer: **20,000** normal + **20,000** `--gc-stress` cases pass (0 slow/failures).

## Lifecycle verification — fast path for host memory charging (Blood `0.0.30`)

Isolated `chain_obj_alloc_5k`: 21 interleaved process pairs pinned to CPU 2, 147 samples per build. Median (IQR), in milliseconds. The initial fix 4 (`b8e3c48`) and the fast path (`c9af9b4`) were measured in separate runs against `main` `37883aa`.

| Build | Before fast path: main | Before: `b8e3c48` | After fast path: main | After: `c9af9b4` |
|---|---:|---:|---:|---:|
| `--release` | 4.761 (4.547–7.306) | 5.424 (4.984–7.781), +13.93% | 4.743 (4.510–6.826) | 4.599 (4.516–6.831), −3.05% |
| `--release --opt z --lto full` | 7.027 (6.808–9.798) | 7.855 (7.574–10.626), +11.77% | 6.872 (6.724–9.093) | 6.883 (6.618–8.873), +0.15% |

The isolated distribution includes garbage-collection iterations. After the fast path, the median paired difference was −0.31% (`--release`) and −0.27% (`--opt z --lto full`). Memory use and GC counts were unchanged.

### Binary size (`--release --opt z --lto full --strip-blame` + `strip`; incremental over `min_host_without` 71,936 B)

| Host | Stripped `37883aa` → `c9af9b4` | Incremental | `.text` `37883aa` → `c9af9b4` |
|---|---:|---:|---:|
| `host_plain` | 284,928 → 284,928 B | 212,992 B | 214,492 → 214,732 B (+240 B) |
| `host_bind` | 297,216 → 297,216 B | 225,280 B | 227,772 → 227,916 B (+144 B) |
| `host_native` | 321,792 → 321,792 B | 249,856 B | 248,556 → 248,796 B (+240 B) |
| `host_full` | 305,408 → 305,408 B | 233,472 B | 233,548 → 234,044 B (+496 B) |

`Vm` size: **904 B** before and after.

### Full benchmark suite (`--release`, 7 interleaved process pairs pinned to CPU 2 = 49 samples)

| Workload | `37883aa` | `c9af9b4` | Delta |
|---|---:|---:|---:|
| `prop_rw_50k` | 11.457 ms | 11.134 ms | -2.82% |
| `collections_2k` | 1.864 ms | 1.836 ms | -1.49% |
| `host_call_10k` | 1.696 ms | 1.709 ms | +0.82% |
| `chain_obj_cached_5k` | 2.665 ms | 2.736 ms | +2.64% |
| `chain_obj_alloc_5k` | 5.073 ms | 5.195 ms | +2.39% |
| `native_get_10k` | 1.451 ms | 1.504 ms | +3.62% |
| `native_set_10k` | 1.443 ms | 1.429 ms | -0.94% |
| `native_call_10k` | 2.129 ms | 2.169 ms | +1.89% |
| `chain_native_5k` | 2.138 ms | 2.187 ms | +2.30% |
| `suspend_resume_10k` | 1.969 ms | 1.971 ms | +0.11% |
| `cancel_10k` | 4.554 ms | 4.433 ms | -2.66% |
| `cb_sync_hit_10k` | 1.679 ms | 1.677 ms | -0.11% |
| `cb_sync_miss_10k` | 2.531 ms | 2.532 ms | +0.05% |
| `cb_async_10k` | 3.406 ms | 3.385 ms | -0.61% |
| `recover_ok_20k` | 2.301 ms | 2.317 ms | +0.71% |
| `recover_fail_20k` | 3.046 ms | 3.094 ms | +1.58% |

An additional isolated check of `native_get_10k` (21 interleaved pairs, 147 samples) measured 1.456 ms (IQR 1.449–1.469) on `main` and 1.465 ms (1.451–1.487) on `c9af9b4`, +0.62%.

### Verification

- Workspace tests: **51/51** in each of dev, release, `--asan`, and `--guard`, including the four lifecycle model tests and the forced-GC fix 4 regression test.
- Conformance: **34/34** pass.
- Fuzzer: **20,000** normal + **20,000** `--gc-stress` cases pass (0 slow/failures).
