// Calibration probe. Shows template t, then switches templates with unload('_cm') at exercise
// ticks 10 (to u), 20 (to t, loading it a second time) and 30 (to u again). The templates log
// what their scripts can see; see t.html. main.js writes lines starting with 'p ', at most 50
// characters each (the log cuts longer lines):
//   gc <typeof> <length> / gc text <source>      the firmware's global gc, looked at, not called
//   recursion <depth> <error>                    how deep a recursive call goes (exercise start)
//   switch <template> tCount:<typeof> uCount:<typeof>   whether main.js sees template variables
//   ui <template>                                getUserInterface calls
var template = 't';
var started = false;
var exerciseTicks = 0;

var log = function (s) {
  while (s.length > 0) {
    systemEvent('p ' + s.substring(0, 50));
    s = s.substring(50);
  }
};

var step = function (name, fn) {
  try {
    fn();
  } catch (e) {
    log(name + ' threw ' + e.name + ': ' + e.message);
  }
};

var lookAtGc = function () {
  log('gc ' + typeof gc + ' ' + (typeof gc === 'function' ? gc.length : '-'));
  if (typeof gc === 'function') log('gc text ' + String(gc));
};

var depth = 0;
var recurse = function () {
  depth++;
  recurse();
};

var recursion = function () {
  depth = 0;
  try {
    recurse();
    log('recursion ' + depth + ' no error');
  } catch (e) {
    log('recursion ' + depth + ' ' + e.name + ': ' + e.message);
  }
};

function onLoad(input, output) {
  output.step = 0;
  step('gc', lookAtGc);
}

function onExerciseStart(input, output) {
  started = true;
  step('recursion', recursion);
}

function evaluate(input, output) {
  if (!started) return;
  exerciseTicks++;
  if (exerciseTicks === 10 || exerciseTicks === 20 || exerciseTicks === 30) {
    template = template === 't' ? 'u' : 't';
    log('switch ' + template + ' tCount:' + typeof tCount + ' uCount:' + typeof uCount);
    output.step = exerciseTicks;
    unload('_cm');
  }
}

function getUserInterface() {
  log('ui ' + template);
  return { template: template };
}
