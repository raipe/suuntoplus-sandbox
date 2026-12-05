// Allocates 4,000-byte arrays until the heap limit refuses one; run with a limit set.
var held = [], err = null;
try { while (held.length < 1000) held.push(new Uint8Array(4000)); } catch (e) { err = e; }
print('oom: held ' + held.length + ' arrays, then ' + (err ? err.name : 'no error'));
held = null;
