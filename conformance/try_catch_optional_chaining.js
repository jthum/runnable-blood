let caught = "none"
function boom() { throw "bad_input" }
try { boom() } catch (e) { caught = e }
const a = null
const b = a?.nested.deep ?? "fallback"
`${caught}|${b}`
