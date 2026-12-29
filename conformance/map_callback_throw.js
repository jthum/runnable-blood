const arr = [1, 2, 3]
const doubled = arr.map(x => x * 2)
let caught = ""
try { arr.map(x => { if (x === 2) { throw "two!" } return x }) } catch (e) { caught = e }
doubled.join("-") + "|" + caught
