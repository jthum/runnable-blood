const name = "world"
const nested = `outer ${`inner ${1 + 2}`} end`
`hello ${name}, ${ { a: [1, 2] }.a.join("-") } | ${nested} | \`quoted\``
