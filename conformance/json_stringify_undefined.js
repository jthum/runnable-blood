const f = () => 1
const show = (v) => v === undefined ? "undefined" : "" + v;
[
  show(JSON.stringify(undefined)),
  show(JSON.stringify()),
  show(JSON.stringify(f)),
  show(JSON.stringify(JSON.parse)),
  show(JSON.stringify(Object)),
  show(JSON.stringify(Array)),
  JSON.stringify({ a: undefined, b: f, c: JSON.parse, d: Object, e: Array, g: 1 }),
  JSON.stringify([undefined, f, JSON.parse, Object, Array, 1]),
  JSON.stringify({ list: [{ a: undefined, b: 2 }, f], fn: f }),
  show(JSON.stringify(JSON)),
  show(JSON.stringify(Math)),
  JSON.stringify({ json: JSON, math: Math }),
  JSON.stringify([JSON, Math]),
].join("|")
