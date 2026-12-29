function makeCounter(start) {
  let n = start
  return () => { n += 1; return n }
}
const c = makeCounter(10)
const a = c()
const b = c()
function fact(k) { return k <= 1 ? 1 : k * fact(k - 1) }
let x = 1; { let x = 99; }
`${a}:${b}:${fact(5)}:${x}`
