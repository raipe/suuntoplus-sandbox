// Calibration probe for how much memory an app can hold. In onLoad it allocates HOLD_BYTES (requested
// bytes: 4,096 B blocks and one smaller block for the rest, each a Uint8Array with a 12 B header) and
// keeps them until the app is unloaded. It never asks for more, so the firmware always has what is left.
// Lines starting with 'p ' go to the system event log:
//   hold <bytes> ok                        all blocks allocated
//   hold <bytes> failed <blocks> <error>   a block could not be allocated: the blocks are freed at once
//   alive <minutes>                        every 60 evaluate calls (they start in the start menu)
//   start, end                             onExerciseStart, onExerciseEnd
// The screen shows the minutes alive.
var HOLD_BYTES = 61440;
var BLOCK_BYTES = 4096;
var BUFFER_HEADER = 12;
var MIN_BLOCK_BYTES = 16;
var blocks = [];
var evaluations = 0;

var log = function (s) {
  systemEvent('p ' + s);
};

var hold = function () {
  var rest = HOLD_BYTES % BLOCK_BYTES;
  var full = (HOLD_BYTES - rest) / BLOCK_BYTES;
  try {
    for (var i = 0; i < full; i++) blocks.push(new Uint8Array(BLOCK_BYTES - BUFFER_HEADER));
    if (rest >= MIN_BLOCK_BYTES) blocks.push(new Uint8Array(rest - BUFFER_HEADER));
    log('hold ' + HOLD_BYTES + ' ok');
  } catch (e) {
    var allocated = blocks.length;
    blocks = [];
    log('hold ' + HOLD_BYTES + ' failed ' + allocated + ' ' + e.name + ': ' + e.message);
  }
};

function onLoad(input, output) {
  output.step = 0;
  hold();
}

function onExerciseStart(input, output) {
  log('start');
}

function evaluate(input, output) {
  evaluations++;
  if (evaluations % 60 === 0) {
    output.step = evaluations / 60;
    log('alive ' + output.step);
  }
}

function onExerciseEnd(input, output) {
  log('end');
}

function getUserInterface() {
  return { template: 't' };
}
