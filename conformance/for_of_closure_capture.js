const fns = []
for (const v of [10, 20, 30]) { fns.push(() => v) }
fns[0]() + fns[1]() + fns[2]()
