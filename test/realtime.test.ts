import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { App, runDefaultScenario, runDefaultScenarioRealtime, runRealtime, type Clock } from '../src/index.ts';
import { pkg, traces } from './helpers.ts';

/**
 * A clock whose sleeps take no time: each moves `t` forward and is recorded. `oversleep` maps a sleep's
 * index to extra milliseconds it takes, as when the computer is suspended during it.
 */
class FakeClock implements Clock {
  t = 0;
  readonly sleeps: number[] = [];
  private readonly oversleep: Record<number, number>;
  constructor(oversleep: Record<number, number> = {}) {
    this.oversleep = oversleep;
  }
  now(): number {
    return this.t;
  }
  async sleep(ms: number): Promise<void> {
    this.t += Math.max(0, ms) + (this.oversleep[this.sleeps.length] ?? 0);
    this.sleeps.push(ms);
  }
}

// evaluate traces 'eval'; onLoad starts a 1.5 s timer that traces 'timer'.
const TIMER_APP = `return function(_e){if(2===_e)setTimeout(function(){trace('timer')},1500);if(1===_e)trace('eval')}`;

describe('real time', () => {
  it('ticks once per second', async () => {
    const app = await App.load(pkg(['evaluate'], TIMER_APP));
    const clock = new FakeClock();
    assert.equal(await runRealtime(app, { seconds: 3, clock }), 3);
    assert.equal(app.time, 3000);
    assert.equal(app.memory().callbacks.evaluate?.calls, 3);
    assert.deepEqual(clock.sleeps, [1000, 1000, 1000]);
    app.dispose();
  });

  it('fires timers between ticks', async () => {
    const app = await App.load(pkg(['onLoad', 'evaluate'], TIMER_APP));
    app.call('onLoad');
    const clock = new FakeClock();
    await runRealtime(app, { seconds: 3, clock });
    assert.deepEqual(clock.sleeps, [1000, 500, 500, 1000]);
    assert.deepEqual(traces(app), ['eval', 'timer', 'eval', 'eval']);
    app.dispose();
  });

  it('skips time the wall clock jumps ahead by, instead of catching up', async () => {
    const app = await App.load(pkg(['evaluate'], TIMER_APP));
    const clock = new FakeClock({ 1: 60_000 });
    await runRealtime(app, { seconds: 4, clock });
    assert.deepEqual(clock.sleeps, [1000, 1000, 1000, 1000]);
    assert.equal(app.time, 4000);
    app.dispose();
  });

  it('catches up lateness within a tick', async () => {
    const app = await App.load(pkg(['evaluate'], TIMER_APP));
    const clock = new FakeClock({ 0: 300 });
    await runRealtime(app, { seconds: 3, clock });
    assert.deepEqual(clock.sleeps, [1000, 700, 1000]);
    app.dispose();
  });

  it('stops when aborted, without throwing', async () => {
    const app = await App.load(pkg(['evaluate'], TIMER_APP));
    const abort = new AbortController();
    const ticks = await runRealtime(app, {
      seconds: 5,
      clock: new FakeClock(),
      signal: abort.signal,
      onTick: (_, t) => t === 2 && abort.abort(),
    });
    assert.equal(ticks, 1);
    app.dispose();
  });

  it('runs the default scenario in real time with the same checkpoints', async () => {
    const fea = readFileSync(new URL('./fixtures/counter.fea', import.meta.url));
    const sync = await App.load(new Uint8Array(fea));
    runDefaultScenario(sync, { ticks: 3 });
    const real = await App.load(new Uint8Array(fea));
    await runDefaultScenarioRealtime(real, { ticks: 3, clock: new FakeClock() });
    const labels = (app: App) => app.memory().checkpoints.map((c) => c.label);
    assert.deepEqual(labels(real), labels(sync));
    sync.dispose();
    real.dispose();
  });
});
