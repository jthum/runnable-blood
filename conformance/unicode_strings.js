const s = "é\é"; [s[0], s[1] === undefined, s.split("").length, s.slice(1), JSON.stringify({ "é": "ü" }), JSON.parse('"\\é"')].join("|")
