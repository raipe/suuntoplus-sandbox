// Real time: moves an App's simulated clock with a wall clock, for apps that talk to real devices.
//
// Each second runs one tick(); a timer due within the second fires at its time through advance(). Events
// from a real device arrive between those calls and run at once (see App: events from outside a script).
import { TICK_MS, type App } from './app.ts';

export interface Clock {
  /** Milliseconds. */
  now(): number;
  /** Waits `ms`; resolves early, without an error, if `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      signal?.addEventListener('abort', done);
    }),
};

export interface RealtimeOptions {
  /** Seconds to run (ticks). */
  seconds: number;
  /** Stops the run early; runRealtime then resolves. */
  signal?: AbortSignal;
  /** Default: systemClock. */
  clock?: Clock;
  /** Called before each tick (1-based), to change inputs. */
  onTick?: (app: App, tick: number) => void;
  /** Called after each tick (1-based). */
  afterTick?: (app: App, tick: number) => void;
}

/** Runs `seconds` ticks of `app` in real time. Resolves with the number of ticks run; never rejects on abort. */
export async function runRealtime(app: App, options: RealtimeOptions): Promise<number> {
  const clock = options.clock ?? systemClock;
  const signal = options.signal;
  /** Wall time minus app time: the app's time `t` is due at wall time `wallOffset + t`. */
  let wallOffset = clock.now() - app.time;
  /**
   * Sleeps until the app's time `appMs` is reached on the wall clock. Lateness of up to a tick is caught
   * up; beyond that (e.g. the computer was suspended) the app's clock resumes from now, skipping the gap.
   */
  const until = (appMs: number) => {
    const now = clock.now();
    if (wallOffset + app.time < now - TICK_MS) wallOffset = now - app.time;
    return clock.sleep(wallOffset + appMs - now, signal);
  };
  let ticks = 0;
  for (let s = 1; s <= options.seconds; s++) {
    const end = (Math.floor(app.time / TICK_MS) + 1) * TICK_MS;
    for (let due = app.nextTimerDue(); due !== undefined && due < end; due = app.nextTimerDue()) {
      await until(due);
      if (signal?.aborted) return ticks;
      app.advance(due - app.time);
    }
    await until(end);
    if (signal?.aborted) return ticks;
    options.onTick?.(app, s);
    if (signal?.aborted) return ticks;
    app.tick();
    ticks++;
    options.afterTick?.(app, s);
  }
  return ticks;
}
