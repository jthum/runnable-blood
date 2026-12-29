const cust = { email: "a@b.co" }
const { email, tier: t = "standard" } = cust
const [first, second = 99] = [42]
const merged = { ...cust, vip: true }
const arr = [...[1, 2], 3]
const add = (x, y = 10, z = x * 2) => x + y + z
let acc = 2; acc *= 5; acc /= 2; acc += 3; acc -= 1
let w = 0; let wsum = 0; while (w < 10) { w += 1; if (w === 3) continue; if (w === 6) break; wsum += w }
let fsum = 0; for (const n of [1, 2, 3, 4, 5]) { if (n === 2) continue; if (n === 5) break; fsum += n }
const types = `${typeof email}:${typeof first}:${typeof merged.vip}:${typeof add}:${typeof null}`
const tern = acc === 7 ? "ok" : "no"
`${email}|${t}|${first}|${second}|${merged.vip}|${arr.join(",")}|${add(3)}|${wsum}|${fsum}|${types}|${tern}`
