// App: a SuuntoPlus app (.fea) loaded into an engine, as the watch runs it.
//
// Loading, as far as it is known how the firmware does it:
// 1. A heap with the watch's native functions and the `_` array (manifest inputs, then outputs).
//    Memory up to here is the baseline; app figures are measured above it.
// 2. main.js (minified) is compiled as a function body, as strict code, and called once. Its top-level
//    `var`s run and it returns the dispatcher `function(_e, _, _d)`, which is kept; the outer function is
//    dropped.
// 3. Each callback is one dispatcher call: _e = event code, _ = the array, _d = the onEvent id.
//
// Events: script work that the watch does asynchronously (subscription notifications, $.get/$.put
// callbacks, timers, events put to /Zapp/{zapp_index}/Event) is queued and run after the current
// callback, before control returns to the host.
//
// Time: a simulated clock, in ms since load. tick() advances it to the next whole second; advance(ms) moves
// it within a second (timers and BLE only).
//
// Views: openView(template) runs the template's scripts in the app's heap, without rendering: uiView
// onLoad, then onActivate, canvas build functions (with a drawing context that records the drawing), and
// outputFormat scripts, twice (then once on each tick). Button handlers run with pressButton(), onTap scripts
// with tap(). As on the watch, each load of a view runs onLoad as a new strict function, and the view's other
// scripts are functions in its scope: they see onLoad's variables, which are not globals and do not outlive
// the view.
// app.ui records what the view asks its display to show (format results, setText/setStyle, navigation,
// drawings).
// closeView() runs onDeactivate and drops the subscriptions the view's scripts made. unload('_cm') replaces
// the view with the one getUserInterface then names, without the old view's onDeactivate.
//
// Assumptions: inputs and outputs start as 0 until their resource has a value; the `_` array keeps its
// identity across calls; a new subscription gets the current value once, then every change;
// /Dev/Time is UTC seconds; /Dev/Time/LocalTime is that plus utcOffset, and /Dev/Time/LocalTime/Min the
// same at the start of its minute (so it changes once a minute). The memory pool resources
// (/Ui/Script/MemoryPool/*) have no value: apps cannot read them on the watch.
import { Engine, JsRef, type EngineVariant, type HeapWalk, type JsValue, type MemoryStats } from '../engine/engine.ts';
import { CALLBACKS, readFea, type CallbackName, type FeaPackage, type Manifest } from './fea.ts';
import { StyleSheet } from './css.ts';
import { describe, installNatives, type LogEntry, type LogKind, type NativeHost } from './natives.ts';
import { DEFAULT_START_TIME, normalizePath, Resources, type ResourceValue } from './resources.ts';
import { AppStorage } from './storage.ts';
import { findDisplay } from './displays.ts';
import {
  arrowToFunction,
  templateEvals,
  templateGraphs,
  templateRanges,
  templateScripts,
  type TemplateEval,
  type TemplateGraph,
  type TemplateRange,
  type ScriptKind,
  type TemplateScript,
} from './template.ts';
import { GRAPH_WINDOW, graphRange, gridLabels, unsupportedGraphInput, type GraphData } from './graph.ts';
import { rangeFraction, type RangeData } from './range.ts';
import { Formatter, type FormatSpec, type UnitSystem } from './format.ts';
import { computeBreakdown, type Breakdown } from './breakdown.ts';
import { Ble, type Peripheral } from './ble.ts';
import { CANVAS_DRAW_OPS, CANVAS_PATH_OPS, UiState, type CanvasDrawing, type CanvasStyle } from './ui.ts';
import { SimulatedPeripheral } from './ble-simulated.ts';

export interface AppOptions {
  variant?: EngineVariant;
  /** Maximum bytes the app may hold above the baseline; allocations beyond it fail. */
  memoryLimit?: number;
  /** Largest single allocation, in bytes; larger ones fail. As `EngineOptions.blockLimit`. */
  blockLimit?: number;
  /**
   * localStorage values, applied over data.jsn (objects as objects, other values as strings). An error on a
   * UI1 display, which has no localStorage.
   */
  storage?: Record<string, unknown>;
  /** Initial input values by manifest name (default: from their resources, else 0). */
  inputs?: Record<string, JsValue>;
  /** Resource values by path, such as `{ '/Activity/Current/Speed': 3.2 }`. */
  resources?: Record<string, ResourceValue>;
  /** UTC time (seconds) at load, for /Dev/Time. Default 2026-06-01T08:00:00Z. */
  startTime?: number;
  /** Local time's offset from UTC, in seconds (3600 for UTC+1), for /Dev/Time/LocalTime. Default 0. */
  utcOffset?: number;
  /**
   * Display ID of the watch (see DISPLAYS), default q. Its width is the width and height of canvases given to
   * build functions. On a UI1 display (s, m, l) localStorage is not declared, and data.jsn is ignored.
   */
  display?: string;
  /** Add a breakdown by kind (see App.breakdown) to every checkpoint. */
  breakdown?: boolean;
  /**
   * Run a full GC after every callback and other script (timer, subscription, ...). Default true: peaks
   * then show what the app needs. With false, garbage waits for Duktape's own GC, which can raise peaks.
   * Whether the watch collects between callbacks is not known; running both ways gives the range.
   */
  gcAfterScripts?: boolean;
  /** The BLE device behind appConn. Default: a SimulatedPeripheral (see App.ble). */
  peripheral?: Peripheral;
  /**
   * Named value formats (Count_Threedigits, ...), for evals and formatValue (see format.ts). Without
   * them, evals with a named format show the plain value.
   */
  formats?: FormatSpec;
  /** Unit system the formats use; also /Settings/Unit/UnitsMode (0 metric, 1 imperial). Default metric. */
  unitSystem?: UnitSystem;
  /** CSS texts of the display, in the order they apply, for getStyle('css:<selector>', property). */
  css?: readonly string[];
  /**
   * What translate('[viewMode]') tells a watch face, which chooses its view by it: 0 full (default), 1 low
   * power, 2 preview.
   */
  viewMode?: number;
}

export interface MemoryAmount {
  bytes: number;
  /** Allocated blocks. */
  blocks: number;
  /** Of those blocks, strings. */
  strings: number;
}

/** What the app holds now, garbage included. All figures are above the baseline. */
export interface MemoryUse extends MemoryAmount {
  /** At the moment most bytes were held since the baseline, compiling main.js included. */
  peak: MemoryAmount;
}

/** Memory at a checkpoint. All byte figures are above the baseline. */
export interface Checkpoint {
  label: string;
  /** Bytes the app holds after a full GC. */
  live: number;
  /** Allocated blocks the app holds after a full GC. */
  blocks: number;
  /** Of those blocks, strings. */
  strings: number;
  /** Highest bytes held at any moment since the previous checkpoint (garbage included). */
  peak: number;
  /** Allocated blocks above the baseline when `peak` was reached. */
  peakBlocks: number;
  /** Of those blocks, strings. */
  peakStrings: number;
  /** Largest single allocation since the previous checkpoint, apart from the engine's own blocks. */
  largestRequest: number;
  /** Largest single allocation for one of the engine's own blocks (a value stack, the string table). */
  largestEngineRequest: number;
  /** Number of allocations since the previous checkpoint. */
  allocations: number;
  /** What `live` consists of, if the app was loaded with `breakdown: true`. */
  breakdown?: Breakdown;
}

export interface CallbackStats {
  calls: number;
  errors: number;
  /** Highest bytes above the baseline during any call (garbage included). */
  maxPeak: number;
  /** Largest single allocation in any call, apart from the engine's own blocks. */
  maxLargestRequest: number;
  /** Largest single allocation for one of the engine's own blocks (a value stack, the string table) in any call. */
  maxLargestEngineRequest: number;
  /** Most allocations in one call. */
  maxAllocations: number;
}

export interface MemoryReport {
  variant: EngineVariant;
  /** Engine bytes before main.js: engine, native functions and the `_` array. */
  baseline: number;
  /** Size of the minified main.js. */
  mainJsBytes: number;
  checkpoints: Checkpoint[];
  /** By main.js callback name, and "timer", "subscription", "$.get callback", "$.put callback". */
  callbacks: Record<string, CallbackStats>;
  /** Allocation attempts refused because of `memoryLimit`, as `MemoryStats.refused`. */
  refused: number;
  /** Requests that failed after every retry, as `MemoryStats.failed`. */
  failed: number;
  /** Largest single allocation allowed; 0 for none. */
  blockLimit: number;
  /** Allocation attempts refused because of `blockLimit`, as `MemoryStats.oversize`. */
  oversize: number;
  /** Largest of the requests refused because of `blockLimit`; 0 if none. */
  largestOversize: number;
}

const DEFAULT_BATTERY_PERCENT = 42;
const BATTERY_PATH = '/Device/Power/BatteryLevel';
const EVENT_PATH = '/Zapp/0/Event';
const LAP_PATH = '/Activity/Trigger';
const OUTPUT_PREFIX = '/Zapp/0/Output/';
const MAX_TASKS_PER_FLUSH = 10000;
export const TICK_MS = 1000;

/** The template name in getUserInterface's result: `{ template: 't' }`. */
function templateName(ui: JsValue): string | undefined {
  if (ui && typeof ui === 'object' && !Array.isArray(ui) && !(ui instanceof Uint8Array) && 'template' in ui) {
    const t = (ui as Record<string, JsValue>).template;
    if (typeof t === 'string') return t;
  }
  return undefined;
}

/** The parameter through which a view's function hands out the functions it creates. */
const VIEW_SLOTS = '__view';

/** `this` in onActivate and onDeactivate, as on the watch (it names the view's element in its warnings). */
const VIEW_ELEMENT_ID = 980001;

type Task =
  | { kind: 'callback'; callback: CallbackName; eventId?: number }
  | { kind: 'script'; label: string; fn: JsRef; args: JsValue[]; release: boolean }
  | { kind: 'reloadView' };

interface View {
  file: string;
  /** onActivate, onDeactivate and button scripts, compiled as functions in the view's scope. */
  handlers: { kind: ScriptKind; detail?: string; fn: JsRef }[];
  /** Canvas build functions in document order; fn is absent if it did not compile. */
  builds: { fn?: JsRef; id?: string }[];
  /** onTap scripts in document order; fn is absent if it did not compile. */
  taps: { fn?: JsRef; touchEnabled: boolean }[];
  /** Eval elements in document order, with the compiled function of an outputFormat script. */
  evals: (TemplateEval & { fn?: JsRef })[];
  /** Graph elements in document order. */
  graphs: TemplateGraph[];
  /** Range elements in document order. */
  ranges: TemplateRange[];
  /** Subscriptions made by the view's scripts, dropped when it closes. */
  subscriptions: Set<number>;
}

/** onButtonEvent's targetData for each pushButton event. */
const BUTTON_EVENT_CODES: Readonly<Record<string, number>> = {
  onLongPressStart: 0,
  onLongPressCancel: 1,
  onLongPressFull: 2,
  onLongPress: 3,
  onClick: 4,
};

/**
 * Drawing context for canvas build functions: the drawing state as properties, and measureText. The
 * drawing methods are native (see installCanvas): they record the calls in app.ui.canvases.
 */
/** Graph types the sandbox keeps data for. */
const GRAPH_TYPES = new Set(['line', 'bar', 'separate bars', 'dot line']);

const CANVAS_CONTEXT = `({width:0,height:0,lineWidth:1,lineCap:'butt',strokeStyle:'#FFF',fillStyle:'#FFF',font:'',
textAlign:'left',textBaseline:'top',
measureText:function(t){return {width:String(t).length*10}}})`;

const STYLE_KEYS = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'font', 'textAlign', 'textBaseline'] as const;

interface Timer {
  id: number;
  due: number;
  ms: number;
  repeat: boolean;
  fn: JsRef;
}

async function readSource(source: string | Uint8Array | FeaPackage): Promise<FeaPackage> {
  if (source instanceof Uint8Array) return readFea(source);
  if (typeof source === 'string') {
    const { readFile } = await import('node:fs/promises');
    return readFea(new Uint8Array(await readFile(source)));
  }
  return source;
}

/** Comparable form of a value, to detect changes. */
function key(v: JsValue): string {
  if (v instanceof JsRef) return `ref:${v.id}`;
  if (v instanceof Uint8Array) return `bytes:${Array.from(v).join(',')}`;
  return JSON.stringify(v) ?? 'undefined';
}

export class App {
  readonly engine: Engine;
  readonly package: FeaPackage;
  readonly manifest: Manifest;
  readonly storage: AppStorage;
  /** Resource values the app reads; set them to drive inputs and subscriptions. */
  readonly resources: Resources;
  /** Callbacks main.js implements. */
  readonly callbacks: readonly CallbackName[];
  /** trace and systemEvent output, script errors, approximated and unimplemented native calls. */
  readonly log: LogEntry[];
  /** The BLE device behind appConn. */
  readonly peripheral: Peripheral;
  /** What the open view shows: formatted values, setText/setStyle, navigation and canvas drawings. */
  readonly ui = new UiState();
  /** Value formats for evals and formatValue. */
  readonly formatter: Formatter;
  /** appConn: the watch's rules on top of the peripheral. */
  private readonly appConn: Ble;
  /** Engine bytes before main.js; see MemoryReport.baseline. */
  baseline = 0;
  /** Engine blocks and strings before main.js. */
  private baselineBlocks = 0;
  private baselineStrings = 0;

  private readonly io: JsRef;
  private readonly inputIndex: Map<string, number>;
  private readonly outputIndex: Map<string, number>;
  private readonly inputSources: Map<string, string[]>; // resource path -> input names
  private dispatcher: JsRef | undefined;
  private running: string | undefined;
  private depth = 0;
  private flushing = false;
  private timeMs = 0;
  private readonly startTime: number;
  private canvasSize = 0;
  private canvas: JsRef | undefined;
  /** The canvas a build function is drawing on, while it runs. */
  private drawing: CanvasDrawing | undefined;
  private view: View | undefined;
  private mode = 0;
  private readonly queue: Task[] = [];
  private readonly subscriptions = new Map<number, { path: string; fn: JsRef | undefined }>();
  private readonly timers = new Map<number, Timer>();
  private nextId = 1;
  private readonly delivered = new Map<string, string>(); // path -> key of the last value seen
  private readonly missing = new Set<string>();
  private readonly used = new Set<string>();
  private readonly checkpoints: Checkpoint[] = [];
  private readonly callbackStats: Record<string, CallbackStats> = {};
  private window = {
    peak: 0,
    peakBlocks: 0,
    peakStrings: 0,
    largestRequest: 0,
    largestEngineRequest: 0,
    allocations: 0,
  };
  /** Engine figures when most bytes were held since the baseline, up to the last absorbPeak(). */
  private highest: MemoryAmount = { bytes: 0, blocks: 0, strings: 0 };
  private baselineWalk: HeapWalk = { live: 0, blocks: 0, items: [] };
  private breakdownAtCheckpoints = false;
  private gcAfterScripts = true;

  private constructor(
    engine: Engine,
    pkg: FeaPackage,
    storage: AppStorage,
    io: JsRef,
    log: LogEntry[],
    startTime: number,
    peripheral: Peripheral,
    formatter: Formatter,
  ) {
    this.engine = engine;
    this.package = pkg;
    this.manifest = pkg.manifest;
    this.callbacks = pkg.callbacks;
    this.storage = storage;
    this.io = io;
    this.log = log;
    this.startTime = startTime;
    this.resources = new Resources((path) => {
      this.resourceChanged(path);
      this.flushIfIdle();
    });
    this.peripheral = peripheral;
    this.formatter = formatter;
    this.appConn = new Ble(
      peripheral,
      (fn, args) => this.hostEvent({ kind: 'script', label: 'BLE event', fn, args, release: false }),
      () => this.timeMs,
      (text) => this.addLog('ble', text),
    );
    const inputs = pkg.manifest.in ?? [];
    this.inputIndex = new Map(inputs.map((d, i) => [d.name, i]));
    this.outputIndex = new Map((pkg.manifest.out ?? []).map((d, i) => [d.name, inputs.length + i]));
    this.inputSources = new Map();
    for (const d of inputs) {
      const p = normalizePath(d.source);
      this.inputSources.set(p, [...(this.inputSources.get(p) ?? []), d.name]);
    }
  }

  /** Loads a .fea (file path, bytes, or a package from readFea) and runs main.js's top level. */
  static async load(source: string | Uint8Array | FeaPackage, options: AppOptions = {}): Promise<App> {
    const display = findDisplay(options.display ?? 'q');
    const hasStorage = display.ui === 2;
    if (!hasStorage && Object.keys(options.storage ?? {}).length > 0) {
      throw new Error(`display ${display.id} has no localStorage to put storage values in`);
    }
    const pkg = await readSource(source);
    const engine = await Engine.create({ variant: options.variant ?? 'lowmem', blockLimit: options.blockLimit });
    try {
      const storage = new AppStorage();
      if (hasStorage && pkg.data) storage.load(pkg.data);
      if (options.storage) storage.load(options.storage);

      const log: LogEntry[] = [];
      let app: App | undefined;
      const styleSheet = new StyleSheet(options.css);
      const host: NativeHost = {
        getResource: (path) => app!.getResource(path),
        putResource: (path, value) => app!.putResource(path, value),
        subscribe: (path, fn) => app!.subscribe(path, fn),
        unsubscribe: (token) => app!.unsubscribe(token),
        setTimer: (fn, ms, repeat) => app!.setTimer(fn, ms, repeat),
        clearTimer: (id) => app!.clearTimer(id),
        defer: (label, fn, args) => app!.enqueue({ kind: 'script', label, fn, args, release: true }),
        control: (target, command) => app!.control(target, command),
        unload: (view) => app!.unload(view),
        get viewMode() {
          return app!.viewMode;
        },
        get ble() {
          return app!.appConn;
        },
        get ui() {
          return app!.ui;
        },
        format: (value, format) => app!.formatter.format(value, format)?.text,
        cssValue: (selector, property) => styleSheet.get(selector, property),
      };
      installNatives({
        engine,
        storage: hasStorage ? storage : undefined,
        files: pkg.files,
        host,
        log: (kind, text) => app!.addLog(kind, text),
      });

      // Outputs start without a value, as on the watch: no handler is called for them before the app sets them.
      const ioValues = [...(pkg.manifest.in ?? []).map(() => 0), ...(pkg.manifest.out ?? []).map(() => undefined)];
      const identity = engine.evaluate('(function (a) { return a; })', { kind: 'expression', asRef: true }) as JsRef;
      const io = engine.call(identity, [ioValues], { asRef: true }) as JsRef;
      identity.release();

      const formatter = new Formatter(options.formats, options.unitSystem);
      const startTime = options.startTime ?? DEFAULT_START_TIME;
      const peripheral = options.peripheral ?? new SimulatedPeripheral();
      app = new App(engine, pkg, storage, io, log, startTime, peripheral, formatter);
      app.canvasSize = display.width;
      app.mode = options.viewMode ?? 0;
      app.resources.set('/Settings/Unit/UnitsMode', formatter.unitSystem === 'imperial' ? 1 : 0);
      app.canvas = engine.evaluate(CANVAS_CONTEXT, { kind: 'expression', name: 'canvas', asRef: true }) as JsRef;
      app.installCanvas();
      const start = app.startTime;
      app.resources.set('/Dev/Time', (t) => start + Math.floor(t / 1000));
      const localStart = start + (options.utcOffset ?? 0);
      app.resources.set('/Dev/Time/LocalTime', (t) => localStart + Math.floor(t / 1000));
      app.resources.set('/Dev/Time/LocalTime/Min', (t) => Math.floor((localStart + Math.floor(t / 1000)) / 60) * 60);
      app.resources.set(BATTERY_PATH, DEFAULT_BATTERY_PERCENT);
      for (const [path, value] of Object.entries(options.resources ?? {})) app.resources.set(path, value);
      for (const [name, value] of Object.entries(options.inputs ?? {})) app.setInput(name, value);
      for (const d of pkg.manifest.in ?? []) {
        const p = normalizePath(d.source);
        if (!(d.name in (options.inputs ?? {})) && app.resources.get(p, 0) === undefined) app.noteMissing(p);
      }

      engine.gc();
      const s = engine.stats();
      app.baseline = s.live;
      app.baselineBlocks = s.blocks;
      app.baselineStrings = s.strings;
      app.baselineWalk = engine.heapWalk();
      app.breakdownAtCheckpoints = options.breakdown ?? false;
      app.gcAfterScripts = options.gcAfterScripts ?? true;
      app.highest = { bytes: s.live, blocks: s.blocks, strings: s.strings };
      app.startWindow(s);
      if (options.memoryLimit !== undefined) engine.setHeapLimit(app.baseline + options.memoryLimit);

      const main = engine.evaluate(pkg.mainJs, {
        kind: 'functionBody',
        name: 'main.js',
        asRef: true,
        strict: true,
      }) as JsRef;
      app.checkpoint('compiled');
      app.running = 'main.js';
      app.dispatcher = engine.call(main, [], { asRef: true }) as JsRef;
      app.running = undefined;
      main.release();
      app.flush();
      app.checkpoint('loaded');
      return app;
    } catch (e) {
      engine.dispose();
      throw e;
    }
  }

  /** Simulated time in ms since load. */
  get time(): number {
    return this.timeMs;
  }

  /** The simulated peripheral behind appConn: notify on it, and see what the app wrote. */
  get ble(): SimulatedPeripheral {
    if (!(this.peripheral instanceof SimulatedPeripheral)) {
      throw new Error('App.ble is the simulated peripheral; this app was loaded with another');
    }
    return this.peripheral;
  }

  /** Whether main.js implements the callback. */
  has(callback: CallbackName): boolean {
    return this.callbacks.includes(callback);
  }

  /**
   * Runs a main.js callback, as the watch would, then the events it caused (subscriptions, timers due,
   * ...). Does nothing (returns undefined) if main.js does not implement it. `eventId` is passed to
   * onEvent. Errors are logged and rethrown as JsError.
   */
  call(callback: CallbackName, eventId?: number): JsValue {
    if (!this.has(callback)) return undefined;
    try {
      return this.runCallback(callback, eventId);
    } finally {
      this.afterScript();
    }
  }

  /**
   * Advances the simulated clock by `seconds` (default 1), each to the next whole second. Each second:
   * time-dependent resources update (notifying subscribers and inputs), BLE events due arrive, evaluate
   * runs, and timers that came due fire.
   */
  tick(seconds = 1): void {
    for (let i = 0; i < seconds; i++) {
      this.timeMs = (Math.floor(this.timeMs / TICK_MS) + 1) * TICK_MS;
      for (const path of this.resources.dynamicPaths()) this.resourceChanged(path);
      this.appConn.advance(this.timeMs);
      if (this.has('evaluate')) this.enqueue({ kind: 'callback', callback: 'evaluate' });
      this.queueDueTimers();
      this.flush();
      this.updateFormats();
      this.sampleGraphs();
      this.updateRanges();
    }
  }

  /**
   * Moves the simulated clock forward by `ms` without a tick: BLE events due arrive and timers due fire;
   * resources are not updated and evaluate does not run.
   */
  advance(ms: number): void {
    this.timeMs += Math.max(0, ms);
    this.appConn.advance(this.timeMs);
    this.queueDueTimers();
    this.flush();
  }

  /** When the next timer is due, in simulated ms, if any is set. */
  nextTimerDue(): number | undefined {
    let due: number | undefined;
    for (const t of this.timers.values()) if (due === undefined || t.due < due) due = t.due;
    return due;
  }

  /** The open view's template file, if any. */
  get openTemplate(): string | undefined {
    return this.view?.file;
  }

  /**
   * Opens a view: runs a template's scripts as the watch does when it shows it (see the top of this
   * file). `template` is a name as getUserInterface returns it ("t") or a file name ("t.xml"). Script
   * errors are logged and counted, not thrown. A view already open is closed first.
   */
  openView(template: string): void {
    if (this.view) this.closeView();
    const file = template.endsWith('.xml') ? template : `${template}.xml`;
    const bytes = this.package.files.get(file);
    if (!bytes) throw new Error(`no template ${file} in the package`);
    const xml = new TextDecoder().decode(bytes);
    const view: View = {
      file,
      handlers: [],
      builds: [],
      taps: [],
      evals: templateEvals(xml),
      graphs: templateGraphs(xml),
      ranges: templateRanges(xml),
      subscriptions: new Set(),
    };
    this.view = view;
    this.ui.clear();
    this.loadView(view, templateScripts(xml));
    this.runHandlers(view, 'onActivate', `${file} onActivate`, { thisArg: VIEW_ELEMENT_ID });
    this.refreshCanvases();
    this.updateFormats();
    this.updateFormats();
    this.startGraphs();
    this.startRanges();
  }

  /**
   * Calls getUserInterface and opens the template it names, or logs an error if the package has none by
   * that name. Returns getUserInterface's result; undefined, and nothing opened, if main.js does not
   * implement it. Errors in getUserInterface are logged and rethrown as JsError.
   */
  openUserInterface(): JsValue {
    if (!this.has('getUserInterface')) return undefined;
    const result = this.call('getUserInterface');
    const template = templateName(result);
    if (template !== undefined && this.package.files.has(`${template}.xml`)) this.openView(template);
    else this.addLog('error', `getUserInterface: no template ${describe(result)} in the package`);
    return result;
  }

  /**
   * Runs the open view's handlers for a button event, such as ("up", "onClick"): the button's
   * onButtonEvent(target, targetData), then the event's own handler, unless onButtonEvent closed or
   * replaced the view. targetData is the event's code; target is undefined, as its value on the watch is
   * not known. Returns false if there is neither handler.
   */
  pressButton(button: string, event = 'onClick'): boolean {
    const view = this.view;
    if (!view) return false;
    const run = (name: string, args?: JsValue[]) => {
      const detail = `${button} ${name}`;
      return this.runHandlers(view, 'button', `${view.file} ${detail}`, { detail, args }) > 0;
    };
    const code = BUTTON_EVENT_CODES[event];
    const common = code !== undefined && run('onButtonEvent', [undefined, code]);
    if (this.view !== view) return common;
    return run(event) || common;
  }

  /**
   * Runs an onTap script of the open view: the one of the element with this number, counting from 0 the
   * elements whose onTap is not empty, in document order. Returns false if there is none, if it did not
   * compile, or if the element's uiView has touchEnabled="false".
   */
  tap(index: number): boolean {
    const { view } = this;
    const tap = view?.taps[index];
    if (!view || !tap?.fn || !tap.touchEnabled) return false;
    const { fn } = tap;
    this.guarded(`${view.file} onTap`, () => this.engine.call(fn, []));
    return true;
  }

  /** The view mode (see AppOptions.viewMode). */
  get viewMode(): number {
    return this.mode;
  }

  /**
   * Changes the view mode (0, 1 or 2, see AppOptions.viewMode; others throw a RangeError). If a view is
   * open, closes it, then opens the one getUserInterface names (see openUserInterface). Does nothing if it
   * is the mode already.
   */
  setViewMode(mode: number): void {
    if (mode !== 0 && mode !== 1 && mode !== 2) throw new RangeError(`view mode ${mode} is not 0, 1 or 2`);
    if (mode === this.mode) return;
    this.mode = mode;
    if (!this.view) return;
    this.closeView();
    this.openUserInterface();
  }

  /** Closes the open view: runs onDeactivate, drops the view's subscriptions and compiled scripts. */
  closeView(): void {
    const view = this.view;
    if (!view) return;
    this.runHandlers(view, 'onDeactivate', `${view.file} onDeactivate`, { thisArg: VIEW_ELEMENT_ID });
    this.dropView();
  }

  setInput(name: string, value: JsValue): void {
    this.engine.set(this.io, this.index(this.inputIndex, name, 'input'), value);
  }

  getInput(name: string): JsValue {
    return this.engine.get(this.io, this.index(this.inputIndex, name, 'input'));
  }

  getOutput(name: string): JsValue {
    return this.engine.get(this.io, this.index(this.outputIndex, name, 'output'));
  }

  /** All outputs by manifest name. */
  outputs(): Record<string, JsValue> {
    const out: Record<string, JsValue> = {};
    for (const name of this.outputIndex.keys()) out[name] = this.getOutput(name);
    return out;
  }

  /** Resource paths the app has used: the sources of its inputs, and what its scripts and views have read so far. */
  usedResources(): string[] {
    return [...new Set([...this.inputSources.keys(), ...this.used])].sort();
  }

  /** Resource paths the app read or subscribed to while they had no value, and input sources without one. */
  missingResources(): string[] {
    return [...this.missing].sort();
  }

  /**
   * Records memory now: runs a full GC and measures what the app holds, plus the peak, largest
   * allocation and allocation count since the previous checkpoint.
   */
  checkpoint(label: string): Checkpoint {
    this.absorbPeak();
    this.engine.gc();
    const s = this.engine.stats();
    const cp: Checkpoint = {
      label,
      live: s.live - this.baseline,
      blocks: s.blocks - this.baselineBlocks,
      strings: s.strings - this.baselineStrings,
      peak: Math.max(this.window.peak, s.live) - this.baseline,
      peakBlocks: (this.window.peak >= s.live ? this.window.peakBlocks : s.blocks) - this.baselineBlocks,
      peakStrings: (this.window.peak >= s.live ? this.window.peakStrings : s.strings) - this.baselineStrings,
      largestRequest: this.window.largestRequest,
      largestEngineRequest: this.window.largestEngineRequest,
      allocations: s.allocations - this.window.allocations,
    };
    if (this.breakdownAtCheckpoints) cp.breakdown = computeBreakdown(this.baselineWalk, this.engine.heapWalk());
    this.checkpoints.push(cp);
    this.startWindow(s);
    return cp;
  }

  private startWindow(s: MemoryStats): void {
    this.window = {
      peak: s.live,
      peakBlocks: s.blocks,
      peakStrings: s.strings,
      largestRequest: 0,
      largestEngineRequest: 0,
      allocations: s.allocations,
    };
    this.engine.resetPeak();
  }

  /**
   * What the app holds now, after a full GC: bytes above the baseline by kind (strings, objects, function
   * code, ...), and the largest items with a hint of what they are.
   */
  breakdown(top = 10): Breakdown {
    this.absorbPeak();
    this.engine.gc();
    return computeBreakdown(this.baselineWalk, this.engine.heapWalk(), top);
  }

  /** What the app holds now and held at its peak. Runs no GC and changes no other figure. */
  memoryUse(): MemoryUse {
    const s = this.engine.stats();
    const aboveBaseline = ({ bytes, blocks, strings }: MemoryAmount): MemoryAmount => ({
      bytes: bytes - this.baseline,
      blocks: blocks - this.baselineBlocks,
      strings: strings - this.baselineStrings,
    });
    return {
      ...aboveBaseline({ bytes: s.live, blocks: s.blocks, strings: s.strings }),
      peak: aboveBaseline(this.highestWith(s)),
    };
  }

  private highestWith(s: MemoryStats): MemoryAmount {
    if (s.peak <= this.highest.bytes) return this.highest;
    return { bytes: s.peak, blocks: s.peakBlocks, strings: s.peakStrings };
  }

  memory(): MemoryReport {
    const s = this.engine.stats();
    return {
      variant: this.engine.variant,
      baseline: this.baseline,
      mainJsBytes: this.package.mainJs.length,
      checkpoints: [...this.checkpoints],
      callbacks: structuredClone(this.callbackStats),
      refused: s.refused,
      failed: s.failed,
      blockLimit: this.engine.blockLimit,
      oversize: s.oversize,
      largestOversize: s.largestOversize,
    };
  }

  dispose(): void {
    this.appConn.close();
    this.engine.dispose();
  }

  // ---- natives' host side ----

  private getResource(path: string): JsValue {
    const p = normalizePath(path);
    if (p.startsWith(OUTPUT_PREFIX)) {
      const name = p.slice(OUTPUT_PREFIX.length);
      if (this.outputIndex.has(name)) return this.getOutput(name);
    }
    this.used.add(p);
    const value = this.resources.get(p, this.timeMs);
    if (value === undefined) this.noteMissing(p);
    return value;
  }

  private putResource(path: string, value: JsValue): void {
    const p = normalizePath(path);
    if (p === EVENT_PATH) {
      if (this.has('onEvent')) this.enqueue({ kind: 'callback', callback: 'onEvent', eventId: Number(value) });
      return;
    }
    if (p === LAP_PATH) {
      if (this.has('onLap')) this.enqueue({ kind: 'callback', callback: 'onLap' });
      return;
    }
    if (p.startsWith(OUTPUT_PREFIX)) {
      const name = p.slice(OUTPUT_PREFIX.length);
      if (this.outputIndex.has(name)) {
        this.engine.set(this.io, this.outputIndex.get(name)!, value);
        return;
      }
    }
    this.addLog('resource', `$.put ${p} ${describe(value)}`);
    this.resources.set(p, value);
  }

  private subscribe(path: string, fn: JsRef | undefined): number {
    const p = normalizePath(path);
    const token = this.nextId++;
    this.subscriptions.set(token, { path: p, fn });
    if (this.view && this.running?.startsWith(this.view.file)) this.view.subscriptions.add(token);
    const value = this.getResource(p);
    if (value !== undefined) this.delivered.set(p, key(value));
    if (fn && value !== undefined) {
      this.enqueue({ kind: 'script', label: 'subscription', fn, args: [value], release: false });
    }
    return token;
  }

  private unsubscribe(token: number): void {
    const s = this.subscriptions.get(token);
    if (!s) return;
    this.subscriptions.delete(token);
    s.fn?.release();
  }

  private setTimer(fn: JsRef, ms: number, repeat: boolean): number {
    const id = this.nextId++;
    this.timers.set(id, { id, due: this.timeMs + ms, ms, repeat, fn });
    return id;
  }

  private clearTimer(id: number): void {
    const t = this.timers.get(id);
    if (!t) return;
    this.timers.delete(id);
    t.fn.release();
  }

  /** unload('_cm'): after the current script, the view is reloaded (see reloadView). */
  private unload(view: string): boolean {
    if (view !== '_cm') return false;
    if (this.view && !this.queue.some((t) => t.kind === 'reloadView')) this.enqueue({ kind: 'reloadView' });
    return true;
  }

  /**
   * Replaces the open view, as the watch does after unload('_cm'): drops it without running its
   * onDeactivate, calls getUserInterface and opens the template it names.
   */
  private reloadView(): void {
    if (!this.view) return;
    this.dropView();
    this.openUserInterface();
  }

  private control(target: string, command: string): boolean {
    if (command !== 'REFRESH') return false;
    this.refreshCanvases(target);
    return true;
  }

  // ---- views ----

  /** Forgets the open view without running onDeactivate. */
  private dropView(): void {
    const view = this.view;
    if (!view) return;
    this.view = undefined;
    this.ui.clear();
    for (const token of view.subscriptions) this.unsubscribe(token);
    for (const h of view.handlers) h.fn.release();
    for (const b of view.builds) b.fn?.release();
    for (const t of view.taps) t.fn?.release();
    for (const e of view.evals) e.fn?.release();
  }

  /**
   * Calls the view's handlers of `kind` (and `detail`, if given) under `label`, with `args`, and
   * `thisArg` as their `this`; returns how many.
   */
  private runHandlers(
    view: View,
    kind: ScriptKind,
    label: string,
    { detail, args = [], thisArg }: { detail?: string; args?: JsValue[]; thisArg?: JsValue } = {},
  ): number {
    const handlers = view.handlers.filter((h) => h.kind === kind && (detail === undefined || h.detail === detail));
    for (const h of handlers) this.guarded(label, () => this.engine.call(h.fn, args, { thisArg }));
    return handlers.length;
  }

  /** Compiles `source`, an expression, as strict code. */
  private compileStrict(label: string, source: string): JsRef {
    return this.engine.evaluate(source, { kind: 'expression', name: label, asRef: true, strict: true }) as JsRef;
  }

  /**
   * Compiles the view's scripts into one strict function and calls it: its body is the onLoad code, and
   * before that code runs it creates the view's other scripts as functions, which so share onLoad's scope.
   * A script that does not compile is logged under its own label and left out.
   */
  private loadView(view: View, scripts: TemplateScript[]): void {
    const file = view.file;
    let pieces: { label: string; source: string; keep: (fn: JsRef) => void }[] = [];
    const body = (source: string, params = '') => `(function (${params}) {\n${source}\n})`;
    const addArrow = (label: string, source: string, keep: (fn: JsRef) => void) => {
      try {
        pieces.push({ label, source: arrowToFunction(source), keep });
      } catch (e) {
        this.scriptError(label, e);
      }
    };
    for (const s of scripts) {
      if (s.kind === 'onActivate' || s.kind === 'onDeactivate' || s.kind === 'button') {
        const label = s.kind === 'button' ? `${file} ${s.detail}` : `${file} ${s.kind}`;
        const keep = (fn: JsRef) => view.handlers.push({ kind: s.kind, detail: s.detail, fn });
        const params = s.kind === 'button' && s.detail?.endsWith(' onButtonEvent') ? 'target, targetData' : '';
        pieces.push({ label, source: body(s.source, params), keep });
      }
      if (s.kind === 'tap') {
        const tap: View['taps'][number] = { touchEnabled: s.touchEnabled !== false };
        view.taps.push(tap);
        pieces.push({ label: `${file} onTap`, source: body(s.source), keep: (fn) => (tap.fn = fn) });
      }
      if (s.kind === 'build') {
        const build: View['builds'][number] = { id: s.id };
        view.builds.push(build);
        addArrow(`${file} build`, s.source, (fn) => (build.fn = fn));
      }
    }
    for (const e of view.evals) {
      if (e.script !== undefined) addArrow(`${file} outputFormat`, e.script, (fn) => (e.fn = fn));
    }
    let onLoad = scripts.filter((s) => s.kind === 'onLoad').map((s) => s.source);
    const label = `${file} onLoad`;
    const compile = () =>
      this.compileStrict(
        label,
        `(function (${VIEW_SLOTS}) {\n${pieces.map((p, i) => `${VIEW_SLOTS}[${i}] = ${p.source};\n`).join('')}` +
          `${onLoad.join('\n;\n')}\n})`,
      );

    let scope: JsValue;
    try {
      scope = compile();
    } catch {
      // Find the scripts that do not compile, log them, and compile the rest.
      const compiles = (pieceLabel: string, source: string) =>
        this.guarded(pieceLabel, () => {
          this.compileStrict(pieceLabel, source).release();
          return true;
        }) === true;
      pieces = pieces.filter((p) => compiles(p.label, p.source));
      onLoad = onLoad.filter((source) => compiles(label, body(source)));
      scope = this.guarded(label, compile);
    }
    if (!(scope instanceof JsRef)) return;
    const slots = this.engine.evaluate('[]', { kind: 'expression', asRef: true }) as JsRef;
    this.guarded(label, () => this.engine.call(scope, [slots]));
    pieces.forEach((p, i) => {
      const fn = this.engine.get(slots, i, { asRef: true });
      if (fn instanceof JsRef) p.keep(fn);
    });
    // The view's functions keep its scope, and with it the slots array, alive: empty it.
    this.engine.set(slots, 'length', 0);
    slots.release();
    scope.release();
  }

  /** Calls the build functions of the open view's canvases (those with id `#id`, if given). */
  private refreshCanvases(target?: string): void {
    const view = this.view;
    if (!view || !this.canvas) return;
    const id = target?.startsWith('#') ? target.slice(1) : undefined;
    view.builds.forEach((b, i) => {
      if (!b.fn || (id !== undefined && b.id !== id)) return;
      this.engine.set(this.canvas!, 'width', this.canvasSize);
      this.engine.set(this.canvas!, 'height', this.canvasSize);
      const drawing: CanvasDrawing = { id: b.id, size: this.canvasSize, ops: [] };
      this.ui.canvases[i] = drawing;
      this.drawing = drawing;
      try {
        this.guarded(`${view.file} build`, () => this.engine.call(b.fn!, [this.canvas!]));
      } finally {
        this.drawing = undefined;
      }
    });
  }

  /**
   * The drawing methods of the canvas context, as natives that record each call in the canvas being
   * built (calls outside a build function are dropped). Natives allocate nothing in the app's heap,
   * as the watch's context would not.
   */
  private installCanvas(): void {
    const canvas = this.canvas!;
    const style = (): CanvasStyle => {
      const s: Record<string, JsValue> = {};
      for (const k of STYLE_KEYS) s[k] = this.engine.get(canvas, k);
      return s as unknown as CanvasStyle;
    };
    const record = (op: string, draws: boolean) => (...args: JsValue[]) => {
      for (const a of args) if (a instanceof JsRef) a.release();
      if (!this.drawing) return;
      const plain = args.filter((a) => !(a instanceof JsRef));
      this.drawing.ops.push(draws ? { op, args: plain, style: style() } : { op, args: plain });
    };
    for (const op of CANVAS_DRAW_OPS) this.engine.defineFunction(canvas, op, record(op, true));
    for (const op of CANVAS_PATH_OPS) this.engine.defineFunction(canvas, op, record(op, false));
  }

  /**
   * What the open view's eval elements show, with their current input: an outputFormat script's result,
   * a value the formatter formats, or the plain value.
   */
  private updateFormats(): void {
    const view = this.view;
    if (!view) return;
    this.ui.formats = view.evals.map((e) => {
      const value = e.input ? this.getResource(e.input) : undefined;
      if (e.script !== undefined) {
        const fn = e.fn;
        const result = fn ? this.guarded(`${view.file} outputFormat`, () => this.engine.call(fn, [value])) : undefined;
        return { input: e.input, format: e.format, value: result };
      }
      const formatted = e.format && value !== undefined ? this.formatter.format(value, e.format) : undefined;
      return { input: e.input, format: e.format, value, ...formatted };
    });
  }

  /** Empty graph data for the open view's graphs, then their first sample. */
  private startGraphs(): void {
    const view = this.view;
    if (!view) return;
    this.ui.graphs = view.graphs.map((g) => {
      for (const name of g.invalid) this.addLog('ui', `graph attribute ${name}: not a number`);
      const data: GraphData = { type: g.type ?? '', samples: [], window: GRAPH_WINDOW, gridLabels: [] };
      if (g.id !== undefined) data.id = g.id;
      if (g.fillReference !== undefined) data.fillReference = g.fillReference;
      const badInput = unsupportedGraphInput(g.input);
      if (g.inputType !== 'subscribe') {
        this.addLog('unimplemented', `graph inputType "${g.inputType}"`);
        data.unsupported = g.inputType;
      } else if (badInput) {
        this.addLog('unimplemented', `graph ${badInput}`);
        data.unsupported = badInput;
      } else if (!GRAPH_TYPES.has(g.type ?? '')) {
        this.addLog('unimplemented', `graph type "${g.type ?? '(none)'}"`);
        data.unsupported = `type ${g.type ?? '(none)'}`;
      } else if (g.type === 'separate bars' && !(g.fill && g.stroke)) {
        data.noMarks = 'separate bars need both a fill and a stroke colour';
        this.addLog('ui', `graph ${data.noMarks}`);
      }
      return data;
    });
    this.sampleGraphs();
  }

  /** Adds the current input value to each simulated graph of the open view; a non-number is a gap (null). */
  private sampleGraphs(): void {
    const view = this.view;
    if (!view) return;
    this.ui.graphs = this.ui.graphs.map((data, i) => {
      if (data.unsupported !== undefined) return data;
      const g = view.graphs[i]!;
      const value = g.input ? this.getResource(g.input) : undefined;
      const sample = typeof value === 'number' && Number.isFinite(value) ? value : null;
      const samples = [...data.samples, sample].slice(-GRAPH_WINDOW);
      const range = graphRange(samples, g);
      const labels = gridLabels(range, g.grid, this.formatter, g.valueFormat);
      const next: GraphData = { ...data, samples, gridLabels: labels };
      delete next.range;
      if (range) next.range = range;
      return next;
    });
  }

  /** The open view's ranges, with the current values of their inputs. */
  private startRanges(): void {
    const view = this.view;
    if (!view) return;
    this.ui.ranges = view.ranges.map(({ id, input, arcStart, arcStop }) => {
      const data: RangeData = { ...(id !== undefined && { id }), arcStart, arcStop };
      const badInput = unsupportedGraphInput(input);
      if (badInput) {
        this.addLog('unimplemented', `range ${badInput}`);
        data.unsupported = badInput;
      }
      return data;
    });
    this.updateRanges();
  }

  private updateRanges(): void {
    const view = this.view;
    if (!view) return;
    this.ui.ranges = this.ui.ranges.map((data, i) => {
      const { input, ubound } = view.ranges[i]!;
      if (data.unsupported !== undefined || !input || !ubound) return data;
      const bound = Number.isNaN(Number(ubound)) ? this.getResource(ubound) : Number(ubound);
      const fraction = rangeFraction(this.getResource(input), bound);
      if (fraction === data.fraction) return data;
      const next: RangeData = { ...data };
      delete next.fraction;
      if (fraction !== undefined) next.fraction = fraction;
      return next;
    });
  }

  /** Runs script work started by the host: errors are logged and counted, then queued work runs. */
  private guarded(label: string, run: () => JsValue): JsValue {
    try {
      return this.runScript(label, run);
    } catch {
      return undefined; // logged by runScript
    } finally {
      this.afterScript();
    }
  }

  // ---- event loop ----

  private enqueue(task: Task): void {
    this.queue.push(task);
  }

  /** Queues work; if the host caused it (no script running), runs it now. */
  private hostEvent(task: Task): void {
    this.enqueue(task);
    this.flushIfIdle();
  }

  /** Runs queued work now if the host caused it (no script running) and a dispatcher is set. */
  private flushIfIdle(): void {
    if (this.depth === 0 && this.dispatcher) this.flush();
  }

  /** A resource may have changed: update inputs fed from it and notify subscribers. */
  private resourceChanged(path: string): void {
    const value = this.resources.get(path, this.timeMs);
    if (path === BATTERY_PATH) this.engine.set(this.engine.global, 'batteryLevel', value ?? 0);
    const k = key(value);
    if (this.delivered.get(path) === k) return;
    this.delivered.set(path, k);
    for (const name of this.inputSources.get(path) ?? []) if (value !== undefined) this.setInput(name, value);
    if (value === undefined) return; // no content: handlers are not called
    for (const s of this.subscriptions.values()) {
      if (s.path === path && s.fn) {
        this.enqueue({ kind: 'script', label: 'subscription', fn: s.fn, args: [value], release: false });
      }
    }
  }

  /** After a script: notify subscribers of changed outputs, then run queued work (outermost call only). */
  private afterScript(): void {
    this.notifyOutputs();
    if (this.depth === 0) this.flush();
  }

  private notifyOutputs(): void {
    for (const s of this.subscriptions.values()) {
      if (!s.fn || !s.path.startsWith(OUTPUT_PREFIX)) continue;
      const value = this.getResource(s.path);
      const k = key(value);
      if (this.delivered.get(s.path) === k) continue;
      this.delivered.set(s.path, k);
      if (value !== undefined) {
        this.enqueue({ kind: 'script', label: 'subscription', fn: s.fn, args: [value], release: false });
      }
    }
  }

  private queueDueTimers(): void {
    const due = [...this.timers.values()]
      .filter((t) => t.due <= this.timeMs)
      .sort((a, b) => a.due - b.due || a.id - b.id);
    for (const t of due) {
      let fires = 1;
      if (t.repeat) {
        const step = Math.max(t.ms, 1);
        fires = Math.min(1000, Math.floor((this.timeMs - t.due) / step) + 1);
        t.due += fires * step;
      } else {
        this.timers.delete(t.id);
      }
      for (let i = 0; i < fires; i++) {
        this.enqueue({ kind: 'script', label: 'timer', fn: t.fn, args: [], release: !t.repeat && i === fires - 1 });
      }
    }
  }

  /** Runs queued work until none is left. */
  private flush(): void {
    if (this.flushing) return;
    this.flushing = true;
    try {
      for (let n = 0; this.queue.length > 0; n++) {
        if (n === MAX_TASKS_PER_FLUSH) {
          this.addLog(
            'error',
            `more than ${MAX_TASKS_PER_FLUSH} queued events in a row; dropping the rest (an event loop?)`,
          );
          this.queue.length = 0;
          break;
        }
        const task = this.queue.shift()!;
        try {
          if (task.kind === 'reloadView') {
            this.reloadView();
          } else if (task.kind === 'callback') {
            this.runCallback(task.callback, task.eventId);
          } else {
            this.runScript(task.label, () => this.engine.call(task.fn, task.args));
          }
        } catch {
          // logged by runScript
        } finally {
          if (task.kind === 'script' && task.release) task.fn.release();
          this.notifyOutputs();
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Runs a main.js callback, if main.js implements it, under its name; returns undefined if not. */
  private runCallback(callback: CallbackName, eventId?: number): JsValue {
    if (!this.has(callback)) return undefined;
    return this.runScript(callback, () =>
      this.engine.call(this.dispatcher!, [CALLBACKS[callback], this.io, eventId]),
    );
  }

  private statsFor(label: string): CallbackStats {
    return (this.callbackStats[label] ??= {
      calls: 0,
      errors: 0,
      maxPeak: 0,
      maxLargestRequest: 0,
      maxLargestEngineRequest: 0,
      maxAllocations: 0,
    });
  }

  /** Logs and counts an error of the script under `label`. */
  private scriptError(label: string, e: unknown): void {
    this.statsFor(label).errors++;
    this.log.push({ kind: 'error', text: e instanceof Error ? e.message : String(e), callback: label });
  }

  /** Runs one piece of script with memory statistics under `label`. */
  private runScript<T>(label: string, run: () => T): T {
    this.absorbPeak();
    const before = this.engine.stats();
    const stats = this.statsFor(label);
    stats.calls++;
    const outer = this.running;
    this.running = label;
    this.depth++;
    try {
      return run();
    } catch (e) {
      this.scriptError(label, e);
      throw e;
    } finally {
      this.depth--;
      this.running = outer;
      const after = this.engine.stats();
      stats.maxPeak = Math.max(stats.maxPeak, after.peak - this.baseline);
      stats.maxLargestRequest = Math.max(stats.maxLargestRequest, after.largestRequest);
      stats.maxLargestEngineRequest = Math.max(stats.maxLargestEngineRequest, after.largestEngineRequest);
      stats.maxAllocations = Math.max(stats.maxAllocations, after.allocations - before.allocations);
      this.absorbPeak();
      if (this.gcAfterScripts && this.depth === 0) this.engine.gc();
    }
  }

  // ---- internals ----

  private addLog(kind: LogKind, text: string): void {
    this.log.push({ kind, text, callback: this.running });
  }

  private noteMissing(path: string): void {
    if (this.missing.has(path)) return;
    this.missing.add(path);
    this.addLog('resource', `no value for ${path}`);
  }

  private index(map: Map<string, number>, name: string, kind: string): number {
    const i = map.get(name);
    if (i === undefined) throw new Error(`no ${kind} named "${name}" in the manifest`);
    return i;
  }

  /** Folds the engine's peak window into the checkpoint window, then starts a new engine window. */
  private absorbPeak(): void {
    const s = this.engine.stats();
    if (s.peak > this.window.peak) {
      this.window.peak = s.peak;
      this.window.peakBlocks = s.peakBlocks;
      this.window.peakStrings = s.peakStrings;
    }
    this.highest = this.highestWith(s);
    this.window.largestRequest = Math.max(this.window.largestRequest, s.largestRequest);
    this.window.largestEngineRequest = Math.max(this.window.largestEngineRequest, s.largestEngineRequest);
    this.engine.resetPeak();
  }
}
