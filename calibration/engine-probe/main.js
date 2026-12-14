// Calibration probe. Writes lines starting with 'p ' to the system event log, at most 50
// characters each (the log cuts lines longer than about 53), in onLoad:
//   step <name>                    before each step; '<name> threw <error>' if it throws
//   <global>:<typeof>              one line per global name tested
//   this <typeof>                  'this' in a plain function call ('undefined' in strict code)
//   undeclared ok|threw            assigning to an undeclared variable (throws in strict code)
//   callee ok|threw                reading arguments.callee (throws in strict code)
//   fnThis <typeof>                'this' in a function made by new Function
//   global <names>                 the global object's own property names, if it can be reached
var log = function (s) {
  while (s.length > 0) {
    systemEvent('p ' + s.substring(0, 50));
    s = s.substring(50);
  }
};

var step = function (name, fn) {
  log('step ' + name);
  try {
    fn();
  } catch (e) {
    log(name + ' threw ' + e.name + ': ' + e.message);
  }
};

var types = function () {
  log('Duktape:' + typeof Duktape);
  log('JSON:' + typeof JSON);
  log('Math:' + typeof Math);
  log('RegExp:' + typeof RegExp);
  log('Proxy:' + typeof Proxy);
  log('Reflect:' + typeof Reflect);
  log('Symbol:' + typeof Symbol);
  log('Promise:' + typeof Promise);
  log('TextEncoder:' + typeof TextEncoder);
  log('TextDecoder:' + typeof TextDecoder);
  log('Map:' + typeof Map);
  log('ArrayBuffer:' + typeof ArrayBuffer);
  log('DataView:' + typeof DataView);
  log('Float64Array:' + typeof Float64Array);
  log('Uint8ClampedArray:' + typeof Uint8ClampedArray);
  log('Function:' + typeof Function);
  log('eval:' + typeof eval);
  log('print:' + typeof print);
  log('require:' + typeof require);
  log('evalFile:' + typeof evalFile);
  log('localStorage:' + typeof localStorage);
  log('$:' + typeof $);
  log('setTimeout:' + typeof setTimeout);
};

var strictness = function () {
  log('this ' + typeof (function () { return this; })());
  try {
    undeclaredProbeVariable = 1;
    log('undeclared ok');
  } catch (e) {
    log('undeclared threw ' + e.name);
  }
  try {
    var callee = (function () { return typeof arguments.callee; })();
    log('callee ok ' + callee);
  } catch (e) {
    log('callee threw ' + e.name);
  }
};

var globals = function () {
  var global = new Function('return this;')();
  log('fnThis ' + typeof global);
  log('global ' + Object.getOwnPropertyNames(global).join(' '));
};

function onLoad(input, output) {
  output.step = 0;
  step('types', types);
  step('strictness', strictness);
  step('globals', globals);
  log('onLoad done');
  output.step = 1;
}

function getUserInterface() {
  return { template: 't' };
}
