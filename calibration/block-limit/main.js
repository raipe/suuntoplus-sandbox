// Calibration probe for the allocator's single-block limit (a bit over 4 KB). Runs once,
// at exercise start, and writes lines starting with 'p ' to the system event log:
//   cap <length>              the longest Uint8Array that can be allocated (request = length + 12)
//   array <length> <error>    push onto one array until its storage cannot grow
//   string <length> <error>   append to one string until it cannot be allocated
//   object <count> <error>    add properties to one object until its table cannot grow
//   function <n> ok|<error>   compile a function of n statements with new Function
// The firmware logs each failed request as 'JSalloc:<bytes> oversize': the sizes asked at
// the failing length give the bytes per element. Each test holds at most one block.
var started = false;

var log = function (s) {
  systemEvent('p ' + s);
};

var describeError = function (e) {
  return e.name + ': ' + e.message;
};

var canAllocate = function (bytes) {
  try {
    return new Uint8Array(bytes).length === bytes;
  } catch (e) {
    return false;
  }
};

var cap = function () {
  var low = 4079;
  var high = 4095;
  while (high - low > 1) {
    var mid = Math.floor((low + high) / 2);
    if (canAllocate(mid)) low = mid;
    else high = mid;
  }
  log('cap ' + low);
};

var array = function () {
  var a = [];
  try {
    for (var i = 0; i < 3000; i++) a.push(i);
    log('array ' + a.length + ' no error');
  } catch (e) {
    log('array ' + a.length + ' ' + describeError(e));
  }
};

var string = function () {
  var s = '';
  try {
    for (var i = 0; i < 6000; i++) s += 'x';
    log('string ' + s.length + ' no error');
  } catch (e) {
    log('string ' + s.length + ' ' + describeError(e));
  }
};

var object = function () {
  var o = {};
  var n = 0;
  try {
    for (var i = 0; i < 2000; i++) {
      o['k' + i] = i;
      n++;
    }
    log('object ' + n + ' no error');
  } catch (e) {
    log('object ' + n + ' ' + describeError(e));
  }
};

var compile = function (statements) {
  var body = 'var x = 0;';
  for (var i = 0; i < statements; i++) body += 'x += a;';
  try {
    var f = new Function('a', body + 'return x;');
    log('function ' + statements + ' ok ' + f(1));
  } catch (e) {
    log('function ' + statements + ' ' + describeError(e));
  }
};

var run = function (name, fn) {
  try {
    fn();
  } catch (e) {
    log(name + ' threw ' + describeError(e));
  }
};

function onLoad(input, output) {
  output.step = 0;
}

function onExerciseStart(input, output) {
  if (started) return;
  started = true;
  run('cap', cap);
  run('array', array);
  run('string', string);
  run('object', object);
  run('function', function () {
    compile(100);
    compile(200);
    compile(400);
    compile(800);
  });
  log('done');
  output.step = 1;
}

function getUserInterface() {
  return { template: 't' };
}
