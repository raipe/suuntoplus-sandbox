// The default scenario: a short exercise with checkpoints, used by the command line.
import type { JsValue } from '../engine/engine.ts';
import type { App, Checkpoint } from './app.ts';
import type { CallbackName } from './fea.ts';

export interface ScenarioOptions {
  /** Seconds of exercise (evaluate calls). Default 60. */
  ticks?: number;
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
 * onLoad, onExerciseStart, getUserInterface and opening the template it names (view scripts),
 * `ticks` seconds (evaluate, timers, subscriptions, outputFormat scripts), closing the view,
 * onExerciseEnd, getSummaryOutputs. Checkpoints: "onLoad", "view" (after getUserInterface and the
 * view's scripts), "tick 1", the middle tick, the last tick and "end".
 */
export function runDefaultScenario(app: App, options: ScenarioOptions = {}): ScenarioResult {
  const ticks = Math.max(1, options.ticks ?? 60);
  const errorsBefore = countErrors(app);
  const call = (cb: CallbackName): JsValue => {
    try {
      return app.call(cb);
    } catch {
      return undefined; // counted from the callback statistics
    }
  };

  call('onLoad');
  app.checkpoint('onLoad');
  call('onExerciseStart');
  const userInterface = call('getUserInterface');
  const template = templateName(userInterface);
  if (template !== undefined && app.package.files.has(`${template}.xml`)) app.openView(template);
  const view = app.openTemplate;
  app.checkpoint('view');

  const middle = Math.ceil(ticks / 2);
  let mid: Checkpoint | undefined;
  let last: Checkpoint | undefined;
  for (let t = 1; t <= ticks; t++) {
    options.onTick?.(app, t);
    app.tick();
    let cp: Checkpoint | undefined;
    if (t === 1 || t === middle || t === ticks) cp = app.checkpoint(`tick ${t}`);
    if (t === middle) mid = cp;
    if (t === ticks) last = cp;
  }

  app.closeView();
  call('onExerciseEnd');
  const summary = call('getSummaryOutputs');
  app.checkpoint('end');

  const growthPerTick = mid && last && ticks > middle ? (last.live - mid.live) / (ticks - middle) : 0;
  return { userInterface, view, summary, errors: countErrors(app) - errorsBefore, growthPerTick };
}

/** The template name in getUserInterface's result: `{ template: 't' }`. */
function templateName(ui: JsValue): string | undefined {
  if (ui && typeof ui === 'object' && !Array.isArray(ui) && !(ui instanceof Uint8Array) && 'template' in ui) {
    const t = (ui as Record<string, JsValue>).template;
    if (typeof t === 'string') return t;
  }
  return undefined;
}

function countErrors(app: App): number {
  return Object.values(app.memory().callbacks).reduce((n, s) => n + s.errors, 0);
}
