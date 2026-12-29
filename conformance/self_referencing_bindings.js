// A binding is in scope inside its own initializer, so closures there can capture it.
const site = { name: "x", alias: (d) => { site.name = d; return site } }
const fact = (n) => n <= 1 ? 1 : n * fact(n - 1)
const factExpr = function (n) { return n <= 1 ? 1 : n * factExpr(n - 1) }
let counter = (n) => n === 0 ? 0 : 1 + counter(n - 1)
// Later declarations in the same scope are visible to closures created before them.
const later = () => declaredBelow
let declaredBelow = 7
function outer() {
  const g = () => inner
  let inner = 8
  return g()
}
function nested() {
  let a = 1
  const make = () => () => b
  let b = a + 1
  return make()()
}
const { first = 1, second = first + 1 } = {};
[site.alias("y").name, fact(5), factExpr(6), counter(4), later(), outer(), nested(), second].join(",")
