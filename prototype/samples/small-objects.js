// 100 small objects, 100 distinct strings and 100 closures, kept alive.
var objs = [], strs = [], fns = [];
for (var i = 0; i < 100; i++) {
  objs.push({ a: i, b: i * 2 });
  strs.push('value-' + i);
  fns.push((function (k) { return function () { return k; }; })(i));
}
