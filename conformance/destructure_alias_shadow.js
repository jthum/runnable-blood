let a = 7; let b = 9; let out = ''; { const r1 = () => a; const r2 = () => b; const { a: x } = { a: 3 }; const { y = false ? 0 : b } = {}; out = [r1(), x, r2(), y].join(',') }; out
