const [a = `${Math.max(1, 2)}`, b = 3] = []
function f() { try { return 4 } catch (e) { return 0 } }
let o; o = { down: (n) => n === 0 ? 5 : o.down(n - 1), up: () => { throw 6 } }
let c = 0
for (const i of [1, 2, 3]) { try { if (i < 3) continue; break } catch (e) {} }
try { c = f(); o.up() } catch (e) { c += e }
[a, b, c, o.down(10)].join(",")
