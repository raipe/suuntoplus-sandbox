// Test app for suuntoplus-sandbox: exercises inputs, outputs, the common callbacks, localStorage and evalFile.
var state;
var history = [];

function onLoad(input, output) {
  state = { step: 1, started: false };
  var config = localStorage.getObject('config');
  if (config) state.step = config.step;
  var visits = parseInt(localStorage.getItem('visits'), 10) || 0;
  localStorage.setItem('visits', visits + 1);
  output.visits = visits + 1;
  output.ticks = 0;
  output.maxHr = 0;
  output.laps = 0;
  output.lastEvent = 0;
  var ext = evalFile('{file_path}/ext1.js');
  var sum = 0;
  for (var i = 0; i < ext.values.length; i++) sum += ext.values[i];
  output.extSum = sum;
}

function onExerciseStart(input, output) {
  state.started = true;
}

function evaluate(input, output) {
  if (!state.started) return;
  output.ticks += state.step;
  if (input.hr > output.maxHr) output.maxHr = input.hr;
  history.push(input.hr);
  if (history.length > 10) history.shift();
}

function onLap(input, output) {
  output.laps++;
}

function onEvent(input, output, eventId) {
  output.lastEvent = eventId;
}

function onExerciseEnd(input, output) {
  state.started = false;
}

function getSummaryOutputs(input, output) {
  return [{ id: 'maxHr', name: 'Max HR', format: 'Count_Threedigits', value: output.maxHr }];
}

function getUserInterface() {
  return { template: 't' };
}
