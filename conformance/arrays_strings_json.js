const nums = [1, 2, 3, 4]
nums.push(5)
let sum = 0
for (const n of nums) { sum += n }
const found = nums.find(x => x > 3)
const has3 = nums.includes(3)
const s = "  hello,world  ".trim()
const parts = s.split(",")
const okStr = s.startsWith("hel") && s.endsWith("ld") && s.includes("o,w")
const obj = { sum, found, has3, len: parts.length, okStr }
const raw = JSON.stringify(obj)
const parsed = JSON.parse(raw)
`${parsed.sum}:${parsed.found}:${parsed.has3}:${parsed.len}:${parsed.okStr}`
