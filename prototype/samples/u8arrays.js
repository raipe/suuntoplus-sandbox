// Seven 4,000-byte typed arrays, kept alive: the per-array cost of a large buffer.
var keep = [];
for (var i = 0; i < 7; i++) keep.push(new Uint8Array(4000));
