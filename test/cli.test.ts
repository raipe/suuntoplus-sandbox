import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const file = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const fixture = (name: string) => file(`${name}.fea`);
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

describe('command line', () => {
  it('prints a breakdown with --breakdown', () => {
    const r = run(fixture('counter'), '--ticks', '3', '--breakdown');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /What the app holds/);
    assert.match(r.stdout, /function code/);
    assert.match(r.stdout, /Functions by source \(tick 3\): main\.js/);
    assert.match(r.stdout, /Largest items \(tick 3\):/);
  });

  it('leaves garbage to the engine with --no-gc-after-callbacks', () => {
    const evaluatePeak = (...options: string[]) => {
      const r = run(fixture('cyclic'), '--ticks', '10', ...options);
      assert.equal(r.status, 0, r.stderr);
      return Number(/evaluate\s+\d+\s+0\s+([\d,]+)/.exec(r.stdout)![1]!.replaceAll(',', ''));
    };
    const collected = evaluatePeak();
    const waits = evaluatePeak('--no-gc-after-callbacks');
    assert.ok(collected < waits, `peak with GC ${collected}, without ${waits}`);
  });

  it('prints a memory report', () => {
    const r = run(fixture('counter'), '--ticks', '30', '--input', 'hr=150'); // its 10-value history is full by tick 15
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Counter 1\.0/);
    assert.match(r.stdout, /live after GC/);
    assert.match(r.stdout, /evaluate\s+40\s+0/); // 10 in the start menu
    assert.match(r.stdout, /ticks=60, maxHr=150/); // evaluate counts only after onExerciseStart
    assert.match(r.stdout, /Growth: 0\.0 B per tick/);
  });

  it('takes resource values and lists inputs without one', () => {
    const missing = run(fixture('counter'), '--ticks', '2');
    assert.match(missing.stdout, /Resources without a value \(set them with --resource\): \/Activity\/Move\/-1\/HeartRate\/Current/);
    const r = run(fixture('counter'), '--ticks', '2', '--resource', 'Activity/Move/-1/HeartRate/Current=142');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /maxHr=142/);
    assert.doesNotMatch(r.stdout, /Resources without a value/);
  });

  it('takes exercise resource values, replaced by --resource', () => {
    const r = run(fixture('counter'), '--ticks', '2', '--exercise-resources');
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Resources without a value/);
    const replaced = run(fixture('counter'), '--ticks', '2', '--exercise-resources',
      '--resource', '/Activity/Move/-1/HeartRate/Current=142');
    assert.match(replaced.stdout, /maxHr=142/);
  });

  it('runs an app for the display given', () => {
    const ui1 = run(fixture('counter'), '--ticks', '2', '--display', 'l');
    assert.equal(ui1.status, 1, 'counter uses localStorage without checking HAS_SETTINGS');
    assert.match(ui1.stdout, /ReferenceError/);
    assert.equal(run(fixture('counter'), '--ticks', '2', '--display', 'o').status, 0);

    const unknown = run(fixture('counter'), '--display', 'x');
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown display "x"/);

    const storage = run(fixture('counter'), '--display', 'l', '--storage', 'visits=1');
    assert.equal(storage.status, 2);
    assert.match(storage.stderr, /display l has no localStorage/);
  });

  it('writes JSON to stdout', () => {
    const r = run(fixture('leaky'), '--ticks', '20', '--json', '-');
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout) as {
      manifest: { name: string };
      outputs: { n: number };
      result: { growthPerTick: number };
      memory: { checkpoints: { label: string }[] };
    };
    assert.equal(report.manifest.name, 'Leaky');
    assert.equal(report.outputs.n, 30);
    assert.ok(report.result.growthPerTick > 20);
    assert.deepEqual(
      report.memory.checkpoints.map((c) => c.label),
      ['compiled', 'loaded', 'onLoad', 'start menu', 'view', 'tick 1', 'tick 10', 'tick 20', 'end'],
    );
  });

  it('compares the highest watch use with the Vertical budget', () => {
    const r = run(fixture('counter'), '--ticks', '2');
    assert.match(
      r.stdout,
      /Suunto Vertical: fits\n {2}watch use [\d,]+ B: peak [\d,]+ B in \d+ blocks, \d+ of them strings/,
    );
    assert.match(r.stdout, /76 B more per string, 61 B per other block/);
    assert.match(r.stdout, /apps held up to 79,991 B there/);
    const json = (...args: string[]) => {
      const out = run(fixture('counter'), '--ticks', '2', '--json', '-', ...args);
      return JSON.parse(out.stdout) as { budget?: { verdict: string; highest: number } };
    };
    assert.equal(json().budget?.verdict, 'fits');
    assert.equal(json('--variant', 'default').budget, undefined);
    assert.equal(json('--memory-limit', '50000').budget, undefined);
  });

  it('runs --menu-ticks seconds in the start menu before onExerciseStart', () => {
    const report = (menuTicks: string) => {
      const r = run(fixture('leaky'), '--ticks', '5', '--menu-ticks', menuTicks, '--json', '-');
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout) as { outputs: { n: number }; memory: { checkpoints: { label: string }[] } };
    };
    const menu = report('3');
    assert.equal(menu.outputs.n, 8);
    assert.ok(menu.memory.checkpoints.some((c) => c.label === 'start menu'));
    const none = report('0');
    assert.equal(none.outputs.n, 5);
    assert.ok(!none.memory.checkpoints.some((c) => c.label === 'start menu'));
    assert.equal(run(fixture('leaky'), '--menu-ticks', '-1').status, 2);
  });

  it('exits 1 when a request fails under the memory limit', () => {
    const r = run(fixture('leaky'), '--ticks', '200', '--memory-limit', '4000');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /Memory limit 4,000 B: [\d,]+ requests? failed \([\d,]+ attempts refused\)/);
  });

  it('exits 0 when every refused attempt is recovered by a GC', () => {
    const r = run(fixture('cyclic'), '--ticks', '30', '--memory-limit', '3000', '--no-gc-after-callbacks');
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /Memory limit 3,000 B: no request failed; [\d,]+ attempts refused, each recovered after a GC/);
  });

  it('reports the block limit, and exits 1 when a request exceeds it', () => {
    const ok = run(fixture('counter'), '--ticks', '3');
    assert.match(ok.stdout, /Block limit 4,096 B: not exceeded/);
    const r = run(fixture('leaky'), '--ticks', '300', '--block-limit', '2048');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /Block limit 2,048 B: \d+ allocation attempts refused, largest request [\d,]+ B/);
  });

  it('exits 2 on bad usage or an unreadable package', () => {
    assert.equal(run().status, 2);
    assert.equal(run(fixture('counter'), '--ticks', 'x').status, 2);
    assert.equal(run('no-such-file.fea').status, 2);
    assert.match(run('--help').stdout, /Usage:/);
  });

  it('replays a BLE trace', () => {
    // A recording from a Polar H7. evaluate connects at tick 1 (1000 ms), and notifications arrive at their
    // recorded time after it: hr 61, recorded at 19105 ms, arrives at 20105 ms, so tick 20 still has 62.
    const r = run(file('hrdevice.dev'), '--ticks', '21', '--menu-ticks', '0', '--ble-replay', file('hr-trace.json'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Outputs: con=1, hr=61/);
  });

  it('replays a real disconnect and reconnect', () => {
    // The Polar H7's battery was taken out and put back: 101 recorded at 44481 ms, 100 at 62916 ms, then
    // notifications from 0 bpm on. With the connect at tick 1, they arrive at ticks 46 and 64.
    const outputs = (ticks: number) => {
      const r = run(file('hrdevice.dev'), '--ticks', String(ticks), '--menu-ticks', '0',
        '--ble-replay', file('hr-disconnect-trace.json'));
      assert.equal(r.status, 0, r.stderr);
      return /Outputs: (.*)/.exec(r.stdout)?.[1];
    };
    assert.equal(outputs(45), 'con=1, hr=50');
    assert.equal(outputs(46), 'con=0, hr=50');
    assert.equal(outputs(65), 'con=1, hr=0');
    assert.equal(outputs(120), 'con=1, hr=52');
  });

  it('refuses a file that is not a trace', () => {
    const r = run(file('hrdevice.dev'), '--ble-replay', fileURLToPath(new URL('../package.json', import.meta.url)));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /cannot read trace .*not a BLE trace/);
  });

  it('refuses --ble-device with --ble-replay', () => {
    const r = run(file('hrdevice.dev'), '--ble-device', 'HRM', '--ble-replay', file('hr-trace.json'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /use either --ble-device or --ble-replay/);
  });

  it('refuses a --ble-service that is not a UUID', () => {
    const r = run(file('hrdevice.dev'), '--ble-device', 'any', '--ble-service', 'heart');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--ble-service "heart" is not a UUID/);
  });

  it('refuses --record without --ble-device', () => {
    const r = run(file('hrdevice.dev'), '--record', 'x.json');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--record needs --ble-device/);
  });
});
