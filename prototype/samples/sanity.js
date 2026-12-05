// Engine correctness checks that packed (NaN-boxed) values and longjmp-based errors could break.
(function () {
  var fails = [];
  function eq(name, got, want) { if (got !== want) fails.push(name + ': got ' + got + ', want ' + want); }
  var nan = 0 / 0;
  eq('NaN self-compare', nan === nan, false);
  eq('isNaN', isNaN(nan), true);
  eq('NaN in array', isNaN([1, nan][1]), true);
  var f = new Float32Array(2); f[0] = nan; eq('Float32Array NaN', isNaN(f[0]), true);
  var u = new Uint8Array([0, 0, 192, 127]); // float32 NaN bit pattern, read back via a DataView
  eq('DataView NaN', isNaN(new DataView(u.buffer).getFloat32(0, true)), true);
  eq('Infinity', 1 / 0, Infinity);
  eq('-0', 1 / -0, -Infinity);
  eq('float math', Math.round(Math.sin(1.2345) * 1e9), 943983324);
  eq('int add', 0x7fffffff + 1, 2147483648);
  eq('JSON', JSON.stringify(JSON.parse('{"a":[1,2.5,"x",null,true]}')), '{"a":[1,2.5,"x",null,true]}');
  var caught = 0;
  for (var i = 0; i < 100; i++) { try { null.x; } catch (e) { caught++; } }
  eq('try/catch x100', caught, 100);
  function depth(n) { return n === 0 ? 0 : 1 + depth(n - 1); }
  eq('recursion 500', depth(500), 500);
  try { (function r() { r(); })(); fails.push('stack overflow not caught'); } catch (e) { eq('stack overflow type', e instanceof RangeError, true); }
  var s = ''; for (var j = 0; j < 200; j++) s += String.fromCharCode(65 + j % 26);
  eq('string build', s.length, 200);
  eq('closure', (function () { var n = 0; return function () { return ++n; }; })()(), 1);
  if (fails.length) throw new Error(fails.join('; '));
  print('sanity ok');
})();
