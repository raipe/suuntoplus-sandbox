// Calibration probe for regular expressions and the value stack. Runs once, at exercise start,
// and writes lines starting with 'p ' to the system event log, at most 50 characters each:
//   regex <test> <result>      a regular expression literal compiled with new Function and used
//                              ('threw <error>' if it does not compile or run)
//   join <n>                   the longest new Array(n + 1).join('x') that works
//   apply <n>                  the most arguments Math.max.apply(null, { length: n }) can pass
//   <test> try <m>             before the same test at m = n + 101 and at n + 201
//   <test> <m> ok|failed       its result
// join and apply put their elements on the value stack. The firmware logs each failed request as
// 'JSalloc:<bytes> oversize' (11 times: Duktape retries); the requests right after the two 'try'
// lines differ by 100 value stack entries. t.html logs what onActivate and onDeactivate see as
// 'this', and runs a regex test from a template script.
var started = false;

var log = function (s) {
  while (s.length > 0) {
    systemEvent('p ' + s.substring(0, 50));
    s = s.substring(50);
  }
};

var describeError = function (e) {
  return e.name + ': ' + e.message;
};

var regex = function (name, source) {
  try {
    log('regex ' + name + ' ' + new Function(source)());
  } catch (e) {
    log('regex ' + name + ' threw ' + describeError(e));
  }
};

// The largest n in [low, high] for which works(n) is true; works(low) must be true.
var largest = function (low, high, works) {
  if (works(high)) return high;
  while (high - low > 1) {
    var mid = Math.floor((low + high) / 2);
    if (works(mid)) low = mid;
    else high = mid;
  }
  return low;
};

var joins = function (n) {
  try {
    return new Array(n + 1).join('x').length === n;
  } catch (e) {
    return false;
  }
};

var applies = function (n) {
  try {
    Math.max.apply(null, { length: n });
    return true;
  } catch (e) {
    return false;
  }
};

var limit = function (name, works) {
  var n = largest(1, 2000, works);
  log(name + ' ' + n);
  for (var m = n + 101; m <= n + 201; m += 100) {
    log(name + ' try ' + m);
    log(name + ' ' + m + (works(m) ? ' ok' : ' failed'));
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
  regex('test', "return /a+b/.test('xaab');");
  regex('replace', "return 'a1b22'.replace(/[0-9]+/g, '#');");
  regex('split', "return 'a, b,c'.split(/, */).length;");
  regex('match', "var m = 'k=v'.match(/(\\w)=(\\w)/); return m && m[2];");
  run('join', function () {
    limit('join', joins);
  });
  run('apply', function () {
    limit('apply', applies);
  });
  log('done');
  output.step = 1;
}

function getUserInterface() {
  return { template: 't' };
}
