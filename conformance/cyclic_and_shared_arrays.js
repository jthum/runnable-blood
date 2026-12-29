const a = [1]; a.push(a)
const s1 = '' + a
const c = [1]; const b = [2, c, [3, null, -4]]; c.push(b, b)
s1 + "|" + c.join(';')
