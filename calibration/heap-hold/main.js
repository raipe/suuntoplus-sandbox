// Calibration probe for how much memory an app can hold. In onLoad it allocates HOLD_BYTES (requested
// bytes: blocks of BLOCK_BYTES and one smaller block for the rest) and keeps them until the app is
// unloaded. It never asks for more, so the firmware always has what is left. Small blocks show the
// watch's overhead per block, which large ones hide. BLOCK_KIND 'bytes' makes each block a Uint8Array
// (a 12 B header, and an object besides); 'string' makes it a unique string (one request of its length
// + 14 B, as measured on a watch), which costs the same in the watch's Duktape and the sandbox's.
// Lines starting with 'p ' go to the system event log:
//   hold <bytes> in <block bytes> <kind> ok                        all blocks allocated
//   hold <bytes> in <block bytes> <kind> failed <blocks> <error>   a block could not be allocated: the
//                                                                  blocks are freed at once
//   alive <minutes>                        every 60 evaluate calls (they start in the start menu)
//   start, end                             onExerciseStart, onExerciseEnd
// The screen shows the minutes alive.
var HOLD_BYTES = 61440;
var BLOCK_BYTES = 4096;
var BLOCK_KIND = 'bytes';
var BUFFER_HEADER = 12;
var STRING_HEADER = 14;
var COUNTER_LENGTH = 6; // the digits that make each string unique: 100000 + its index
var MIN_BLOCK_BYTES = STRING_HEADER + COUNTER_LENGTH + 4;
var CHUNK_LENGTH = 256; // an array of more than about 500 elements needs a block over 4,096 B
var chunks = [];
var held = 0;
var evaluations = 0;

var log = function (s) {
  systemEvent('p ' + s);
};

var keep = function (block) {
  var chunk = chunks[chunks.length - 1];
  if (!chunk || chunk.length === CHUNK_LENGTH) {
    chunk = [];
    chunks.push(chunk);
  }
  chunk.push(block);
  held++;
};

// A string of 'x' of the given length, built by doubling (join would need a value stack entry per
// character). It never builds a longer one: a concatenation asks for a buffer of its result's length.
var filler = function (length) {
  var s = 'x';
  while (s.length * 2 <= length) s += s;
  return s + s.substring(0, length - s.length);
};

// A function that makes a block asking for `bytes`.
var blockMaker = function (bytes) {
  if (BLOCK_KIND !== 'string') {
    return function () {
      return new Uint8Array(bytes - BUFFER_HEADER);
    };
  }
  var prefix = filler(bytes - STRING_HEADER - COUNTER_LENGTH);
  return function () {
    return prefix + (100000 + held);
  };
};

var hold = function () {
  var rest = HOLD_BYTES % BLOCK_BYTES;
  var full = (HOLD_BYTES - rest) / BLOCK_BYTES;
  var what = 'hold ' + HOLD_BYTES + ' in ' + BLOCK_BYTES + ' ' + BLOCK_KIND;
  try {
    var fullBlock = blockMaker(BLOCK_BYTES);
    for (var i = 0; i < full; i++) keep(fullBlock());
    if (rest >= MIN_BLOCK_BYTES) keep(blockMaker(rest)());
    log(what + ' ok');
  } catch (e) {
    chunks = [];
    log(what + ' failed ' + held + ' ' + e.name + ': ' + e.message);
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
