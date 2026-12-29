import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  App,
  exerciseResources,
  Formatter,
  normalizePath,
  watchResources,
  type AppOptions,
  type CallbackName,
  type Manifest,
} from '../src/index.ts';
import { DEFAULT_START_TIME } from '../src/runtime/resources.ts';
import { pkg, traces } from './helpers.ts';

const load = (callbacks: CallbackName[], body: string, manifest: Partial<Manifest> = {}, options: AppOptions = {}) =>
  App.load(pkg(callbacks, body, manifest), options);

describe('watchResources', () => {
  it('has the same altitude as exerciseResources', () => {
    assert.equal(watchResources()['/Fusion/Altitude'], exerciseResources()['/Activity/Current/Altitude']);
  });

  it('has sunrise and sunset on the day of the start time', () => {
    const day = 20816 * 86400;
    const values = watchResources(day + 71640);
    const formatter = new Formatter(undefined, 'metric');
    const time = (path: string) => formatter.format(values[path] as number, 'time HH:mm')?.text;
    assert.equal(Math.floor((values['/Outdoor/Sunrise/Today'] as number) / 86400), 20816);
    assert.equal(time('/Outdoor/Sunrise/Today'), '09:20');
    assert.equal(time('/Outdoor/Sunset/Today'), '15:15');
  });

  it('has sunrise and sunset on the day an app starts by default', () => {
    const day = Math.floor(DEFAULT_START_TIME / 86400);
    assert.equal(Math.floor((watchResources()['/Outdoor/Sunset/Today'] as number) / 86400), day);
  });

  it('has the storm alarm and the alarm clock, both off', () => {
    const values = watchResources();
    assert.equal(values['/Outdoor/StormAlarm/Status'], 0);
    assert.equal(values['/Multiple/AlarmClock/Status'], 0);
  });
});

describe('globals of the watch', () => {
  const body = 'return function(){return [powersave, batteryLevel]}';

  it('has power save off, and the battery level of its resource', async () => {
    const app = await load(['onLoad'], body);
    assert.deepEqual(app.call('onLoad'), [false, 42]);
    app.resources.set('/Device/Power/BatteryLevel', 7);
    assert.deepEqual(app.call('onLoad'), [false, 7]);
    app.resources.delete('/Device/Power/BatteryLevel');
    assert.deepEqual(app.call('onLoad'), [false, 0]);
    app.dispose();
  });

  it('has the battery level given at load, also when it changes with time', async () => {
    const level = (ms: number) => 80 - ms / 1000;
    const app = await load(['onLoad'], body, {}, { resources: { '/Device/Power/BatteryLevel': level } });
    assert.deepEqual(app.call('onLoad'), [false, 80]);
    app.tick(3);
    assert.deepEqual(app.call('onLoad'), [false, 77]);
    app.dispose();
  });

  it('does not count them as memory of the app', async () => {
    const app = await load([], 'return function(){}');
    const before = app.checkpoint('before').live;
    app.resources.set('/Device/Power/BatteryLevel', 7);
    assert.equal(app.checkpoint('after').live, before);
    app.dispose();
  });
});

describe('resources', () => {
  it('tells which resources the app has used: inputs, and those read in scripts and views', async () => {
    const view = '<uiView><eval><input>/B</input></eval><range><input>/C</input><ubound>/D</ubound></range></uiView>';
    const body = "return function(){$.get('E'+1,function(){});$.subscribe('/F',function(){});$.put('/G',1);" +
      "$.get('/Zapp/{zapp_index}/Output/o',function(){})}";
    const manifest = { in: [{ name: 'a', source: 'A' }], out: [{ name: 'o' }] } as Partial<Manifest>;
    const app = await App.load(pkg(['onLoad'], body, manifest, { 't.xml': view }), { resources: { '/B': 1, '/H': 1 } });
    assert.deepEqual(app.usedResources(), ['/A']);
    app.call('onLoad');
    assert.deepEqual(app.usedResources(), ['/A', '/E1', '/F']);
    app.openView('t');
    assert.deepEqual(app.usedResources(), ['/A', '/B', '/C', '/D', '/E1', '/F']);
    app.dispose();
  });

  it('normalizes paths', () => {
    assert.equal(normalizePath('Zapp/{zapp_index}/Output/x'), '/Zapp/0/Output/x');
    assert.equal(normalizePath('/Dev/Time'), '/Dev/Time');
  });

  it('exercise resources: a steady run, by the simulated time', async () => {
    const app = await load([], '', {}, { resources: exerciseResources() });
    assert.equal(app.resources.get('/Activity/Current/Speed', 0), 3.2);
    assert.equal(app.resources.get('/Activity/Move/-1/HeartRate/Current', 0), 135 / 60);
    assert.equal(app.resources.get('/Activity/Move/-1/Duration/Current', 10_500), 10);
    assert.equal(app.resources.get('/Activity/Move/-1/Distance/Current', 10_000), 32);
    assert.deepEqual(app.resources.get('/Fusion/Location/GeoCoordinates', 0), {
      latitude: 602721132,
      longitude: 249728867,
      altitude: 20,
    });
    assert.notEqual(exerciseResources(), exerciseResources());
    app.dispose();
  });

  it('feeds manifest inputs from resources, updating them as values change', async () => {
    const app = await load(['evaluate'], 'return function(_e,_){return _[0]+":"+_[1]}', {
      in: [
        { name: 'speed', source: '/Activity/Current/Speed', type: 'subscribe' },
        { name: 'utc', source: 'Dev/Time', type: 'subscribe' },
      ],
    }, { resources: { '/Activity/Current/Speed': 3.5 }, startTime: 1000 });
    assert.equal(app.getInput('speed'), 3.5);
    assert.equal(app.getInput('utc'), 1000);
    app.resources.set('/Activity/Current/Speed', 4);
    app.tick();
    assert.equal(app.getInput('speed'), 4);
    assert.equal(app.getInput('utc'), 1001);
    app.dispose();
  });

  it('local time: /Dev/Time plus utcOffset, and by the minute', async () => {
    const app = await load(['evaluate'], 'return function(_e,_){return _[0]+":"+_[1]}', {
      in: [
        { name: 'local', source: '/Dev/Time/LocalTime', type: 'subscribe' },
        { name: 'min', source: '/Dev/Time/LocalTime/Min', type: 'subscribe' },
      ],
    }, { startTime: 1798, utcOffset: 7200 });
    assert.equal(app.getInput('local'), 8998);
    assert.equal(app.getInput('min'), 8940);
    app.tick();
    assert.equal(app.getInput('local'), 8999);
    assert.equal(app.getInput('min'), 8940, 'same minute');
    app.tick();
    assert.equal(app.getInput('min'), 9000, 'next minute');
    app.dispose();
  });

  it('battery level: 42 % unless given', async () => {
    const byDefault = await load([], '');
    assert.equal(byDefault.resources.get('/Device/Power/BatteryLevel', 0), 42);
    byDefault.dispose();
    const given = await load([], '', {}, { resources: { '/Device/Power/BatteryLevel': 80 } });
    assert.equal(given.resources.get('/Device/Power/BatteryLevel', 0), 80);
    given.dispose();
  });

  it('$.get returns true and passes the value to its callback after the script', async () => {
    const app = await load(
      ['onLoad'],
      'return function(){trace("v", $.get("/A/B"));$.get("A/B", function(v){trace("cb", v)});trace("end")}',
      {},
      { resources: { '/A/B': 7 } },
    );
    app.call('onLoad');
    assert.deepEqual(traces(app), ['v true', 'end', 'cb 7']);
    assert.equal(app.log.find((e) => e.text === 'cb 7')?.callback, '$.get callback');
    app.dispose();
  });

  it('records resources read without a value', async () => {
    const app = await load(['onLoad'], 'return function(){$.get("/No/Such", function(){trace("called")})}');
    app.call('onLoad');
    assert.deepEqual(app.missingResources(), ['/No/Such']);
    assert.deepEqual(traces(app), []); // no content: the handler is not called
    app.dispose();
  });

  it('$.subscribe delivers the current value, then changes, until unsubscribed', async () => {
    const app = await load(
      ['onLoad', 'onEvent'],
      'var t;return function(_e){if(_e==2)t=$.subscribe("/S",function(v){trace("s",v)});else $.unsubscribe(t)}',
      {},
      { resources: { '/S': 1 } },
    );
    app.call('onLoad');
    app.resources.set('/S', 1); // unchanged: not delivered again
    app.resources.set('/S', 2);
    app.call('onEvent', 0);
    app.resources.set('/S', 3);
    assert.deepEqual(traces(app), ['s 1', 's 2']);
    app.dispose();
  });

  it('notifies subscribers of the app outputs', async () => {
    const app = await load(
      ['onLoad', 'evaluate'],
      'var n=0;return function(_e,_){' +
        'if(_e==2)$.subscribe("/Zapp/{zapp_index}/Output/n",function(v){trace("n",v)});else _[0]=++n}',
      { out: [{ name: 'n' }] },
    );
    app.call('onLoad');
    app.tick(2);
    assert.deepEqual(traces(app), ['n 1', 'n 2']);
    app.dispose();
  });

  it('$.put to the event path runs onEvent; to /Activity/Trigger runs onLap; elsewhere sets the resource', async () => {
    const app = await load(
      ['onLoad', 'onEvent', 'onLap'],
      'return function(_e,_,_d){if(_e==2){$.put("/Zapp/{zapp_index}/Event",5,null,"int32");' +
        '$.put("/Activity/Trigger",0);$.put("/X",9)}else trace(_e,_d)}',
    );
    app.call('onLoad');
    assert.deepEqual(traces(app), ['16384 5', '4 undefined']);
    assert.equal(app.resources.get('/X', 0), 9);
    app.dispose();
  });

  it('$.put writes app outputs', async () => {
    const app = await load(['onLoad'], 'return function(){$.put("/Zapp/{zapp_index}/Output/o",42)}', {
      out: [{ name: 'o' }],
    });
    app.call('onLoad');
    assert.equal(app.getOutput('o'), 42);
    app.dispose();
  });
});

describe('timers', () => {
  it('setTimeout fires once on the simulated clock; clearTimeout cancels', async () => {
    const app = await load(
      ['onLoad'],
      'return function(){setTimeout(function(){trace("a")},1500);' +
        'var b=setTimeout(function(){trace("b")},1000);clearTimeout(b);setTimeout(function(){trace("c")},0)}',
    );
    app.call('onLoad');
    assert.deepEqual(traces(app), []);
    app.tick();
    assert.deepEqual(traces(app), ['c']);
    app.tick(3);
    assert.deepEqual(traces(app), ['c', 'a']);
    assert.equal(app.memory().callbacks.timer?.calls, 2);
    app.dispose();
  });

  it('setInterval repeats until cleared, catching up within a tick', async () => {
    const app = await load(
      ['onLoad', 'onEvent'],
      'var i,n=0;return function(_e){if(_e==2)i=setInterval(function(){n++},500);else{clearInterval(i);trace(n)}}',
    );
    app.call('onLoad');
    app.tick(2);
    app.call('onEvent', 0);
    app.tick(2);
    app.call('onEvent', 0);
    assert.deepEqual(traces(app), ['4', '4']);
    app.dispose();
  });

  it('released timer functions do not keep memory', async () => {
    const app = await load(['evaluate'], 'return function(){setTimeout(function(){var a=[1,2,3]},0)}');
    app.tick(5);
    const a = app.checkpoint('a').live;
    app.tick(20);
    assert.equal(app.checkpoint('b').live, a);
    app.dispose();
  });
});

describe('approximated natives', () => {
  it('translate returns its text; formatValue returns the value as text', async () => {
    const app = await load(['onLoad'], 'return function(){return translate("Hello")+"|"+formatValue(1.23456,"Speed")}');
    assert.equal(app.call('onLoad'), 'Hello|1.23');
    assert.deepEqual(
      app.log.filter((e) => e.kind === 'approximated').map((e) => e.text),
      ['translate("Hello")', 'formatValue(1.23456, "Speed")'],
    );
    app.dispose();
  });
});
