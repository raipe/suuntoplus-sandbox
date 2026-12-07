import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.fea`, import.meta.url));
const file = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

describe('command line', () => {
  it('prints a breakdown with --breakdown', () => {
    const r = run(fixture('counter'), '--ticks', '3', '--breakdown', '--gc-after-callbacks');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /What the app holds/);
    assert.match(r.stdout, /function code/);
    assert.match(r.stdout, /Functions by source \(tick 3\): main\.js/);
    assert.match(r.stdout, /Largest items \(tick 3\):/);
  });

  it('prints a memory report', () => {
    const r = run(fixture('counter'), '--ticks', '30', '--input', 'hr=150'); // its 10-value history is full by tick 15
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Counter 1\.0/);
    assert.match(r.stdout, /live after GC/);
    assert.match(r.stdout, /evaluate\s+30\s+0/);
    assert.match(r.stdout, /ticks=60, maxHr=150/);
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

  it('writes JSON to stdout', () => {
    const r = run(fixture('leaky'), '--ticks', '20', '--json', '-');
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.manifest.name, 'Leaky');
    assert.equal(report.outputs.n, 20);
    assert.ok(report.result.growthPerTick > 20);
    assert.deepEqual(
      report.memory.checkpoints.map((c: { label: string }) => c.label),
      ['compiled', 'loaded', 'onLoad', 'view', 'tick 1', 'tick 10', 'tick 20', 'end'],
    );
  });

  it('exits 1 when the memory limit is exceeded', () => {
    const r = run(fixture('leaky'), '--ticks', '200', '--memory-limit', '4000');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /allocations refused/);
  });

  it('exits 2 on bad usage or an unreadable package', () => {
    assert.equal(run().status, 2);
    assert.equal(run(fixture('counter'), '--ticks', 'x').status, 2);
    assert.equal(run('no-such-file.fea').status, 2);
    assert.match(run('--help').stdout, /Usage:/);
  });

  it('replays a BLE trace', () => {
    // evaluate connects at tick 1 (1000 ms); notifications follow at 3000 + 1000 i ms after it, so tick 8
    // (8000 ms) has i = 4: hr 124. The app runs from tick 4.
    const r = run(file('hrdevice.dev'), '--ticks', '8', '--ble-replay', file('hr-trace.json'));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Outputs: con=1, hr=124/);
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
