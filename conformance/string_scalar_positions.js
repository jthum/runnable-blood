const s = "café!"
const e = "a\u{1F600}b"
const m = "e\u0301x"
JSON.stringify([s.length, s[3], s[4], s[5], s.slice(3, 4), s.slice(-2), s.slice(4, 2), e.length, e[1], e.slice(1), e.split(""), m.length, m.slice(0, 2) === "e\u0301"])
