// Test app for suuntoplus-sandbox: grows by one object per evaluate.
var kept = [];

function evaluate(input, output) {
  kept.push({ i: kept.length, s: 'item' + kept.length });
  output.n = kept.length;
}

function getUserInterface() {
  return { template: 't' };
}
