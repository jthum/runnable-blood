# Runnable 02 — Baseline vs Final Measurements

All measurements were captured on the same machine and toolchain, with benchmarks kept outside the shipped binary.

## Environment
- **Toolchain:** Blood `0.0.28` (`#de7e0ab5`)
- **Machine:** `linux-x86_64`, 8-core Intel Xeon
- **Baseline commit:** `bfe255c` (`main`, Runnable 01 / ES-subset, verified 51/51 tests & 58/58 conformance on Blood `0.0.28`)
- **Final commit:** `lang-02` (Runnable 02 + in-VM `CallbackIter`, 8/8 unit test suites, 30/30 conformance, 10,000 fuzz cases with 0 crashes/hangs)
- **Size flags:** `blood build --release --opt z --lto full --strip-blame` followed by `strip`
- **Speed flags:** `blood build --release` (5 runs per benchmark; medians reported)

---

## 1. Binary Size (Stripped, Bytes)

| Artifact | Baseline (`bfe255c`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| Minimal host **without** Runnable (`--opt z --lto full --strip-blame`) | 75,952 B | 75,952 B | — |
| Minimal host **with** Runnable (`--opt z --lto full --strip-blame`) | 313,520 B | **297,136 B** | **-16,384 B (-5.2%)** |
| **Incremental Runnable engine size** (with − without) | **237,568 B** (232.0 KiB) | **221,184 B** (216.0 KiB) | **-16,384 B (-6.9%)** |
| CLI (`--opt z --lto full --strip-blame`, stripped) | 325,888 B | **309,504 B** | **-16,384 B (-5.0%)** |
| CLI (`--opt z --lto full`, stripped, blame kept) | 387,480 B | **362,904 B** | **-24,576 B (-6.3%)** |

---

## 2. Execution Speed (5-Run Medians)

| Benchmark | Baseline (`bfe255c`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| `order` cold compile + run (1,000 iters) | 9,004 ns/iter | **7,717 ns/iter** | **-14.3% faster** |
| `order` warm cached run (1,000 iters) | 1,654 ns/iter | **1,456 ns/iter** | **-12.0% faster** |
| `objects` cold callback-heavy (1,000 iters) | 320,668 ns/iter | **295,830 ns/iter** | **-7.7% faster** |
| `objects` warm callback-heavy (1,000 iters) | 297,793 ns/iter | **266,601 ns/iter** | **-10.5% faster** |
| Closure creation (50 × 1,000 closures) | 10,243,092 ns (205 ns/cl) | 10,530,302 ns (211 ns/cl) | +2.8% (parity; no `CellObj`) |
| Recovery success path (50 × 1,000: `try/catch` vs `else`) | 8,477,582 ns (170 ns/call) | **8,187,991 ns** (164 ns/call) | **-3.4% faster** |
| Recovery failure path (50 × 1,000: `throw` vs `fail`) | 9,572,634 ns (191 ns/call) | **7,811,056 ns** (156 ns/call) | **-18.4% faster** |

---

## 3. Collection Callbacks A/B: Native Re-entry vs In-VM `CallbackIter`

| Metric | Native re-entry (`lang-02` pre-Stage 3) | In-VM `CallbackIter` (`lang-02` Stage 3) | Delta |
|---|---:|---:|---:|
| CLI stripped size (`--opt z --lto full --strip-blame`) | 305,408 B | 309,504 B | +4,096 B (+1.3%) |
| `order` warm (1,000 iters) | 1,480 ns/iter | 1,456 ns/iter | -1.6% |
| `objects` warm (callback-heavy, 1,000 iters) | 319,565 ns/iter | **266,601 ns/iter** | **-16.6% faster** |

---

## 4. Memory & Process RSS

| Metric | Baseline (`bfe255c`) | Final (`lang-02`) | Delta |
|---|---:|---:|---:|
| VM heap idle | 0 B | **0 B** | 0 B |
| VM heap before requests | 96 B | **0 B** | -96 B |
| VM heap peak across 200 fresh requests | 459,328 B | **341,600 B** | **-25.6% lower** |
| VM heap retained after 200 requests + GC | 64 B | **0 B** | **-64 B (zero retained)** |
| Process max RSS (`order` 1,000 iters) | — | **2,736 KiB** | — |
| Process max RSS (`objects` 1,000 iters) | — | **3,068 KiB** | — |
| Process max RSS (microbench 50×1,000 + 200 reqs) | — | **8,156 KiB** | — |
