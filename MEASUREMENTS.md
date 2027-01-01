# Runnable 02 — Baseline vs Final Measurements

All measurements were captured on the same machine and toolchain, with benchmarks kept outside the shipped binary.

## Environment
- **Toolchain:** Blood `0.0.28` (`#de7e0ab5`)
- **Machine:** `linux-x86_64`, 8-core Intel Xeon
- **Baseline commit:** `bfe255c` (`main`, Runnable 01 / ES-subset, verified 51/51 tests & 58/58 conformance on Blood `0.0.28`)
- **Initial `lang-02` commit:** `d460476` (Runnable 02 + in-VM `CallbackIter`, before footprint diet)
- **Final `lang-02` commit:** post-diet (Stages A–C footprint cuts, 8/8 unit test suites, 30/30 conformance, 5,000+ fuzz cases with 0 crashes/hangs)
- **Size flags:** `blood build --release --opt z --lto full --strip-blame` followed by `strip`
- **Speed flags:** `blood build --release` (5 runs per benchmark; medians reported)

---

## 1. Binary Size (Stripped, Bytes)

| Artifact | Baseline (`bfe255c`) | Initial `lang-02` (`d460476`) | Final `lang-02` (Lean) | Delta vs Baseline | Delta vs `d460476` |
|---|---:|---:|---:|---:|---:|
| Minimal host **without** Runnable (`--opt z --lto full --strip-blame`) | 75,952 B | 75,952 B | 75,952 B | — | — |
| Minimal host **with** Runnable (`--opt z --lto full --strip-blame`) | 313,520 B | 297,136 B | **243,888 B** | **-69,632 B (-22.2%)** | **-53,248 B (-17.9%)** |
| **Incremental Runnable engine size** (with − without) | **237,568 B** (232.0 KiB) | 221,184 B (216.0 KiB) | **167,936 B** (164.0 KiB) | **-69,632 B (-29.3%)** | **-53,248 B (-24.1%)** |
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

## 6. Restored Features Above 164 KiB Lean Baseline (Isolated Incremental Deltas)

Measured on `min_host_with_final` (`--release --opt z --lto full --strip-blame`, stripped, vs `75,952 B` minimal host without Runnable):

| Commit | Feature | Min-Host WITH | Incremental Size | Isolated Delta |
|---|---|---:|---:|---:|
| `4e08c3d` | Lean Baseline (164.0 KiB) | 243,888 B | 167,936 B | — |
| `3c1a346` | Linear-time `std.text.find` / `contains` + streaming `split` | 252,080 B | 176,128 B | **+8,192 B (+8.0 KiB)** |
| `a5b3328` | Unicode-aware `toLowerCase` / `toUpperCase` | 272,560 B | 196,608 B | **+20,480 B (+20.0 KiB)** *(**0 B** if host uses `std.text.lower/upper`)* |
| `3f130c6` | Generic `type(value)` global | 272,560 B | 196,608 B | **+0 B** |
| `ab5120e` | Stable native `arr.sort()` (homogeneous num/str) | 272,560 B | 196,608 B | **+0 B** |
| `d7e77f7` | `arr.sortBy(fn)` via in-VM `CallbackIter` | **272,560 B** | **196,608 B** (192.0 KiB) | **+0 B** |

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
