const o = { a: 1, b: 2 }
const ks = Object.keys(o).join(",")
const vs = Object.values(o).join(",")
const es = Object.entries(o).map(e => `${e[0]}=${e[1]}`).join(",")
const isA = `${Array.isArray([1])}:${Array.isArray(o)}`
const xs = [3, 1, 4, 1, 5]
const red = xs.reduce((a, b) => a + b, 0)
const sm = xs.some(x => x > 4)
const ev = xs.every(x => x > 0)
const sl = xs.slice(1, 4).join(",")
const fm = [1, 2].flatMap(x => [x, x * 10]).join(",")
const sorted = [...xs].sort((a, b) => a - b).join(",")
const st = "Hello World".replace("World", "Blood").slice(0, 11).toLowerCase() + "/" + "ab".toUpperCase()
const m = `${Math.floor(2.9)}:${Math.ceil(2.1)}:${Math.round(2.6)}:${Math.min(5, 2, 8)}:${Math.max(5, 2, 8)}:${Math.abs(-7)}`
`${ks}|${vs}|${es}|${isA}|${red}|${sm}|${ev}|${sl}|${fm}|${sorted}|${st}|${m}`
