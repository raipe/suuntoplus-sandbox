// The default scenario: a short exercise with checkpoints, used by the command line.
import type { JsValue } from '../engine/engine.ts';
import type { App, Checkpoint } from './app.ts';
import type { CallbackName } from './fea.ts';
import { runRealtime, type Clock } from './realtime.ts';

export interface ScenarioOptions {
  /** Seconds of exercise (evaluate calls). Default 60. */
  ticks?: number;
  /**
   * Seconds in the start menu before the exercise starts: evaluate calls between onLoad and
   * onExerciseStart, as on the watch. Default 10; 0 for none.
   */
  menuTicks?: number;
  /** Called before each tick (1-based), to change inputs. */
  onTick?: (app: App, tick: number) => void;
}

export interface ScenarioResult {
  /** Return value of getUserInterface. */
  userInterface: JsValue;
  /** Template file opened as the view, if getUserInterface named one that is in the package. */
  view?: string;
  /** Return value of getSummaryOutputs. */
  summary: JsValue;
  /** Script errors during the scenario (also in app.log). The scenario continues after an error. */
  errors: number;
  /**
   * Change of live bytes (after GC) per tick over the second half of the ticks: a leak indicator. The
   * first half is skipped, so that buffers an app fills up at the start do not count.
   */
  growthPerTick: number;
}

/**
 * onLoad, `menuTicks` seconds in the start menu (evaluate, timers, subscriptions), onExerciseStart,
 * getUserInterface and opening the template it names (view scripts), `ticks` seconds (evaluate, timers,
 * subscriptions, outputFormat scripts), closing the view, onExerciseEnd, getSummaryOutputs. Checkpoints:
 * "onLoad", "start menu" (if `menuTicks` is not 0), "view" (after getUserInterface and the view's
 * scripts), "tick 1", the middle tick, the last tick and "end".
 */
export function runDefaultScenario(app: App, options: ScenarioOptions = {}): ScenarioResult {
  const loaded = load(app, options);
  for (let t = 1; t <= loaded.menuTicks; t++) app.tick();
  const run = begin(app, options, loaded);
  for (let t = 1; t <= run.ticks; t++) {
    options.onTick?.(app, t);
    app.tick();
    run.ticked(t);
  }
  return run.finish();
}

export interface RealtimeScenarioOptions extends ScenarioOptions {
  /** Ends the ticks early; the scenario then finishes as usual. */
  signal?: AbortSignal;
  /** Default: systemClock. */
  clock?: Clock;
}

/**
 * The default scenario with its ticks, start menu included, in real time (runRealtime), for apps that
 * talk to real devices. Same steps and checkpoints; if aborted, the last tick that ran counts as the last.
 */
export async function runDefaultScenarioRealtime(
  app: App,
  options: RealtimeScenarioOptions = {},
): Promise<ScenarioResult> {
  const loaded = load(app, options);
  await runRealtime(app, { seconds: loaded.menuTicks, signal: options.signal, clock: options.clock });
  const run = begin(app, options, loaded);
  const ran = await runRealtime(app, {
    seconds: run.ticks,
    signal: options.signal,
    clock: options.clock,
    onTick: options.onTick,
    afterTick: (_, t) => run.ticked(t),
  });
  if (ran > 0 && ran < run.ticks) run.ticked(ran, true);
  return run.finish();
}

function call(app: App, cb: CallbackName): JsValue {
  try {
    return app.call(cb);
  } catch {
    return undefined; // counted from the callback statistics
  }
}

interface Loaded {
  /** Start menu ticks to run before begin. */
  menuTicks: number;
  /** Script errors before the scenario. */
  errorsBefore: number;
}

/** Calls onLoad. */
function load(app: App, options: ScenarioOptions): Loaded {
  const errorsBefore = countErrors(app);
  call(app, 'onLoad');
  app.checkpoint('onLoad');
  return { menuTicks: Math.max(0, options.menuTicks ?? 10), errorsBefore };
}

/**
 * The steps after the start menu and before the exercise ticks; returns what records the ticks and runs
 * the steps after them.
 */
function begin(app: App, options: ScenarioOptions, { menuTicks, errorsBefore }: Loaded) {
  const ticks = Math.max(1, options.ticks ?? 60);
  if (menuTicks > 0) app.checkpoint('start menu');
  call(app, 'onExerciseStart');
  let userInterface: JsValue = undefined;
  try {
    userInterface = app.openUserInterface();
  } catch {
    // counted from the callback statistics
  }
  const view = app.openTemplate;
  app.checkpoint('view');

  const middle = Math.ceil(ticks / 2);
  let mid: Checkpoint | undefined;
  let last: Checkpoint | undefined;
  let lastCheckpointed = 0;
  let lastTick = 0;
  return {
    ticks,
    /** Tick `t` has run; `final` if it is the last (the run may end before `ticks`). */
    ticked(t: number, final = false): void {
      if ((t === 1 || t === middle || t === ticks || final) && t !== lastCheckpointed) {
        last = app.checkpoint(`tick ${t}`);
        lastCheckpointed = t;
      }
      if (t === middle) mid = last;
      lastTick = t;
    },
    finish(): ScenarioResult {
      app.closeView();
      call(app, 'onExerciseEnd');
      const summary = call(app, 'getSummaryOutputs');
      app.checkpoint('end');
      const growthPerTick = mid && last && lastTick > middle ? (last.live - mid.live) / (lastTick - middle) : 0;
      return { userInterface, view, summary, errors: countErrors(app) - errorsBefore, growthPerTick };
    },
  };
}

function countErrors(app: App): number {
  return Object.values(app.memory().callbacks).reduce((n, s) => n + s.errors, 0);
}
