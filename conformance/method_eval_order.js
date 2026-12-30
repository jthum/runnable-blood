const o = { m: () => 1 }; const swap = () => { o.m = () => 2; return 0 }; o.m(swap())
