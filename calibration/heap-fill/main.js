// WARNING: this probe froze the watch in every run, which then had to be restarted. Use heap-hold instead.
//
// Calibration probe for the heap free to an app. Fills the heap with 4,096 B blocks until one cannot be
// allocated, then with 1,024 B blocks, then frees them all. It stops there because the firmware
// allocates from the same heap while the probe runs: filling with smaller blocks left it without
// memory and the watch rebooted. Lines starting with 'p ' go to the system event log:
//   <when> 4096 <n>       4,096 B blocks held, logged before the 1,024 B fill starts
//   <when> 1024 <n>       1,024 B blocks held on top of them, logged before they are freed
//   <when> last <error>   the error that ended the 1,024 B fill
//   <when> escaped <n4096> <n1024> <error>
//                         instead of the lines not yet logged: the heap had no room left to catch the
//                         error in the fill (the counts are what it held)
// When a 1,024 B request fails, less than 1 KB is free, maybe nothing: the watch can still run out of
// memory then, but the 4,096 B count is logged before.
// Each block is a Uint8Array whose data asks that many bytes, plus a list node. <when> is m30 (the 30th
// evaluate before exercise start: evaluate runs in the start menu), s (onExerciseStart), e60 or e120
// (the 60th and 120th evaluate after it). The firmware logs each failed request as 'JSalloc:<bytes>'
// (11 times: Duktape retries).
//
// With localStorage 'replay' set to '<n4096>,<n1024>', it allocates exactly those blocks in
// onExerciseStart instead, logs 's replay ok' or 's replay short', and does nothing at the other times.
// match.ts uses it to find the sandbox memory limit that holds what the watch held.
var DATA_LENGTHS = [4084, 1012]; // + 12 B buffer header: 4096, 1024
var BLOCK_SIZES = [4096, 1024];
var MAX_BLOCKS = 500;
var evaluations = 0;
var started = false;
var fills = 0;

var log = function (s) {
  systemEvent('p ' + s);
};

// Holds as many blocks of each size as it can, or up to max[i] of them, counting them in
// result.counts. Without max, logs each count while the blocks are still held, the last one after
// dropping a block so that the log line has room. With max, it still tries one more block of each size
// and drops it, so that a request fails (and the emergency GC runs) where it did in the fill that gave
// max.
var fillBlocks = function (when, max, result) {
  var counts = result.counts;
  var head = null;
  for (var i = 0; i < DATA_LENGTHS.length; i++) {
    var limit = max ? max[i] : MAX_BLOCKS;
    try {
      while (counts[i] < limit) {
        head = { p: head, b: new Uint8Array(DATA_LENGTHS[i]) };
        counts[i]++;
      }
      if (max) new Uint8Array(DATA_LENGTHS[i]);
    } catch (e) {
      result.last = e;
    }
    if (!max) {
      if (i === DATA_LENGTHS.length - 1 && head) head = head.p;
      log(when + ' ' + BLOCK_SIZES[i] + ' ' + counts[i]);
    }
  }
};

// If an error escapes fillBlocks, its blocks are freed as it unwinds and the counts so far are kept.
var fill = function (when, max) {
  var result = { counts: [0, 0], last: null, escaped: false };
  try {
    fillBlocks(when, max, result);
  } catch (e) {
    result.last = e;
    result.escaped = true;
  }
  return result;
};

var replayCounts = function () {
  var s = localStorage.getItem('replay');
  if (!s) return null;
  var max = s.split(',');
  for (var i = 0; i < max.length; i++) max[i] = Number(max[i]);
  return max;
};

var probe = function (when, output) {
  var replay = replayCounts();
  if (replay) {
    if (when !== 's') return;
    var r = fill(when, replay);
    var held = r.counts.join(',') === replay.join(',');
    log(when + ' replay ' + (held ? 'ok' : 'short ' + r.counts.join(',')));
  } else {
    var f = fill(when, null);
    var error = f.last ? f.last.name + ': ' + f.last.message : 'none';
    if (f.escaped) log(when + ' escaped ' + f.counts.join(' ') + ' ' + error);
    else log(when + ' last ' + error);
  }
  output.step = ++fills;
};

function onLoad(input, output) {
  output.step = 0;
}

function onExerciseStart(input, output) {
  started = true;
  evaluations = 0;
  probe('s', output);
}

function evaluate(input, output) {
  evaluations++;
  if (!started && evaluations === 30) probe('m30', output);
  if (started && evaluations === 60) probe('e60', output);
  if (started && evaluations === 120) probe('e120', output);
}

function getUserInterface() {
  return { template: 't' };
}
