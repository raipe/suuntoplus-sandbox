// Test app for suuntoplus-sandbox: keeps nothing, but every evaluate leaves objects that refer to
// themselves, which only a mark-and-sweep GC frees.
var ticks = 0;

function evaluate(input, output) {
  for (var i = 0; i < 20; i++) {
    var o = { i: i };
    o.self = o;
  }
  ticks++;
  output.n = ticks;
}

function getUserInterface() {
  return { template: 't' };
}
