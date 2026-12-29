// Declarations after an object pattern are hoisted like any other.
const { a } = { a: 1 }
const get = () => b
let b = a + 1
function f() {
  const { c } = { c: 3 }
  const read = () => d
  for (const x of [{ v: 4 }]) { const g = () => e; let e = x.v }
  let d = c + 1
  return read()
}
const h = () => { const { k } = { k: 5 }; const r = () => m; const m = k; return r() };
[get(), f(), h()].join(",")
