// line comment
const a = 1 /* block
comment */ + 2
let b = a
b += 1
const o = {
  x: b
};
[a, b, o.x].join(",")
