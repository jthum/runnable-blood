use mlua::{Lua, Value, LuaSerdeExt};
use std::time::Instant;
use std::fs;

fn read_rss_kib() -> u64 {
    if let Ok(s) = fs::read_to_string("/proc/self/status") {
        for line in s.lines() {
            if let Some(rest) = line.strip_prefix("VmRSS:") {
                if let Some(tok) = rest.split_whitespace().next() {
                    if let Ok(v) = tok.parse::<u64>() {
                        return v;
                    }
                }
            }
        }
    }
    0
}

fn median_ns(mut samples: Vec<u128>) -> u128 {
    samples.sort_unstable();
    samples[samples.len() / 2]
}

fn bench<F: FnMut()>(name: &str, warmup: usize, runs: usize, mut f: F) {
    for _ in 0..warmup { f(); }
    let mut times = Vec::with_capacity(runs);
    for _ in 0..runs {
        let t0 = Instant::now();
        f();
        times.push(t0.elapsed().as_nanos());
    }
    let med = median_ns(times);
    println!("luau_mlua {:<28} median={:>10.2} us", name, med as f64 / 1000.0);
}

fn main() -> mlua::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("mem_idle") {
        let rss0 = read_rss_kib();
        let mut vms = Vec::with_capacity(1000);
        for _ in 0..1000 {
            vms.push(Lua::new());
        }
        let rss1 = read_rss_kib();
        println!("luau_mlua idle n=1000 rss_before_KiB={} rss_after_KiB={} rss_delta_KiB={} per_vm_B={}",
            rss0, rss1, rss1.saturating_sub(rss0), (rss1.saturating_sub(rss0) * 1024) / 1000);
        std::hint::black_box(vms.len());
        return Ok(());
    }

    let lua = Lua::new();
    let globals = lua.globals();
    let host = lua.create_table()?;
    let add_fn = lua.create_function(|_, (a, b): (f64, f64)| Ok(a + b))?;
    host.set("add", add_fn)?;
    let log_fn = lua.create_function(|_, _msg: String| Ok(true))?;
    host.set("log", log_fn)?;
    globals.set("host", host)?;

    // W1: fib(20) + closure accumulator
    let w1_src = r#"
        local function fib(n)
            if n < 2 then return n end
            return fib(n - 1) + fib(n - 2)
        end
        local function make_adder(base)
            return function(x) return base + x end
        end
        local add5 = make_adder(5)
        local acc = 0
        for i = 0, 99 do acc = acc + add5(i) end
        return fib(20) + acc
    "#;
    let w1_chunk = lua.load(w1_src).into_function()?;
    let v1: f64 = w1_chunk.call(())?;
    assert_eq!(v1 as i64, 6765 + 5450);
    bench("W1_fib20_closures_warm", 5, 25, || {
        let v: f64 = w1_chunk.call(()).unwrap();
        std::hint::black_box(v);
    });

    // W2: 1000 host calls
    let w2_src = r#"
        local sum = 0
        for i = 0, 999 do
            sum = host.add(sum, i)
        end
        return sum
    "#;
    let w2_chunk = lua.load(w2_src).into_function()?;
    let v2: f64 = w2_chunk.call(())?;
    assert_eq!(v2 as i64, 499500);
    bench("W2_host_calls_1000_warm", 5, 25, || {
        let v: f64 = w2_chunk.call(()).unwrap();
        std::hint::black_box(v);
    });

    // W3: Realistic CMS / Runway handler (50 articles: filter, map, sort, summary string, JSON)
    let w3_src = r#"
        local items = {}
        for i = 1, 50 do
            items[i] = {
                id = i,
                title = "Article " .. tostring(i),
                published = (i % 3 ~= 0),
                views = (i * 37) % 500,
                category = (i % 2 == 0) and "eng" or "news"
            }
        end
        local filtered = {}
        for i = 1, #items do
            local it = items[i]
            if it.published and it.views >= 100 then
                table.insert(filtered, {
                    id = it.id,
                    slug = it.category .. "-" .. tostring(it.id),
                    title = it.title,
                    score = it.views * 1.5
                })
            end
        end
        table.sort(filtered, function(a, b) return a.score > b.score end)
        local top = {}
        local total = 0
        for i = 1, math.min(5, #filtered) do
            top[i] = filtered[i]
            total = total + filtered[i].score
        end
        host.log("rendered " .. tostring(#top) .. " items")
        return { count = #filtered, top_total = total, top = top }
    "#;
    let w3_chunk = lua.load(w3_src).into_function()?;
    let v3: Value = w3_chunk.call(())?;
    let j3 = serde_json::to_string(&v3).unwrap();
    assert!(j3.contains("top_total"));
    bench("W3_cms_handler_warm", 5, 25, || {
        let v: Value = w3_chunk.call(()).unwrap();
        let j = serde_json::to_string(&v).unwrap();
        std::hint::black_box(j);
    });
    bench("W3_cms_handler_cold", 3, 15, || {
        let l = Lua::new();
        let h = l.create_table().unwrap();
        h.set("log", l.create_function(|_, _m: String| Ok(true)).unwrap()).unwrap();
        l.globals().set("host", h).unwrap();
        let v: Value = l.load(w3_src).eval().unwrap();
        let j = serde_json::to_string(&v).unwrap();
        std::hint::black_box(j);
    });

    // W4: Turin harness / policy hook with error recovery
    let w4_src = r#"
        local orders = {}
        for i = 1, 20 do
            orders[i] = { id = i, paid = (i % 4 ~= 0), total = i * 12.5, tier = (i % 5 == 0) and "gold" or "std" }
        end
        local function risky(x)
            if x > 100 then error("quota") end
            return x * 0.9
        end
        local sum = 0
        for i = 1, #orders do
            local o = orders[i]
            if o.paid then
                local ok, res = pcall(risky, o.total)
                local net = ok and res or o.total
                if o.tier == "gold" then net = net - 5 end
                sum = sum + net
            end
        end
        host.log("policy_ok")
        return sum
    "#;
    let w4_chunk = lua.load(w4_src).into_function()?;
    let v4: f64 = w4_chunk.call(())?;
    assert!(v4 > 0.0);
    bench("W4_turin_policy_warm", 5, 25, || {
        let v: f64 = w4_chunk.call(()).unwrap();
        std::hint::black_box(v);
    });

    Ok(())
}
