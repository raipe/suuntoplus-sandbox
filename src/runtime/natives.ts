// Functions the watch provides to app scripts.
//
// Implemented: $ (get, put, subscribe, unsubscribe), control(target, 'REFRESH'), unload('_cm'), localStorage (getItem,
// setItem, getObject, setObject), appConn and enabledZappId (BLE, see ble.ts), evalFile,
// setTimeout/clearTimeout (plus setInterval/clearInterval, which apps use though the reference does not
// list them), trace, systemEvent, getStyle('css:<selector>', property) from the display's CSS rules.
// Approximated: translate (returns its argument), formatValue with a format the app's spec does not know
// (returns the value as text).
// Recorded in app.ui (see ui.ts), with no other effect: setText, setStyle, setVis (as the visibility style),
// gaugeControl (as rotations), navigate, next, previous, first, last, open, close, select.
// transformation(), a value for setStyle's TRANSFORMCONTENT, reaches app.ui as a CSS transform of its rotate
// calls. The reference lists neither it nor setVis, but the watch has both.
// Everything else in the SuuntoPlus reference is a stub that records the call and returns undefined, so
// apps run and the report shows what they needed.
// Removed: Date, JSON, RegExp. Apps on the watch have none (typeof is "undefined" in main.js and in template
// scripts). Only the globals are deleted: the engine still holds the built-ins, so they stay in the
// baseline, and regular expression literals still work.
import { type Engine, JsRef, type JsValue } from '../engine/engine.ts';
import type { AppStorage } from './storage.ts';
import type { Ble } from './ble.ts';
import { UI_COMMANDS, type UiState } from './ui.ts';

export type LogKind = 'trace' | 'systemEvent' | 'unimplemented' | 'approximated' | 'ui' | 'resource' | 'error' | 'ble';

export interface LogEntry {
  kind: LogKind;
  text: string;
  /** What was running when the entry was made: a callback name, "timer", "subscription", ... */
  callback?: string;
}

/** What the natives need from the app: resources, the event queue and timers. */
export interface NativeHost {
  /** Current value of a resource (or app output); undefined if it has none. */
  getResource(path: string): JsValue;
  /** A put request: sets a resource, or triggers an app event for event paths. */
  putResource(path: string, value: JsValue): void;
  /** Subscribes `fn` (kept until unsubscribed; may be absent) to a resource; returns the token. */
  subscribe(path: string, fn: JsRef | undefined): number;
  unsubscribe(token: number): void;
  /** Schedules `fn` (kept until it fires, or for good if repeating) on the simulated clock; returns its id. */
  setTimer(fn: JsRef, ms: number, repeat: boolean): number;
  clearTimer(id: number): void;
  /** Calls `fn` with `args` after the current script, then releases it. */
  defer(label: string, fn: JsRef, args: JsValue[]): void;
  /** control(target, command): returns false if the command is not simulated. */
  control(target: string, command: string): boolean;
  /** unload(view): returns false if the view is not simulated. */
  unload(view: string): boolean;
  /** What translate('[viewMode]') tells. */
  viewMode: number;
  /** appConn's rules, over the app's peripheral. */
  ble: Ble;
  /** Where setText, setStyle and the navigation calls are recorded. */
  ui: UiState;
  /** A value as a format shows it; undefined if the format is not known. */
  format(value: JsValue, format: string): string | undefined;
  /** A property's value in the display's CSS rules for a selector; undefined if they do not set it. */
  cssValue(selector: string, property: string): string | undefined;
}

export interface NativeContext {
  engine: Engine;
  /** Without it, localStorage is not declared. */
  storage?: AppStorage;
  files: Map<string, Uint8Array>;
  host: NativeHost;
  log: (kind: LogKind, text: string) => void;
}

/** Native functions from the SuuntoPlus reference that are not simulated yet. */
const STUBS = ['playIndication'] as const;

const DAY_S = 24 * 60 * 60;

/** Turns clockwise for a gaugeControl value, by its unit. The units of time take seconds since 1970, local time. */
const TURNS: Partial<Record<string, (value: number) => number>> = {
  radian: (v) => v / (2 * Math.PI),
  degree: (v) => v / 360,
  portion: (v) => v,
  second: (v) => (v % 60) / 60,
  minute: (v) => (v % 3600) / 3600,
  hour: (v) => (v % (DAY_S / 2)) / (DAY_S / 2),
  'hour 24': (v) => (v % DAY_S) / DAY_S,
};

export function describe(v: JsValue): string {
  if (v instanceof JsRef) return '[function]';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v instanceof Uint8Array) return `Uint8Array(${v.length})`;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Releases function references among native arguments the native does not keep. */
function dropRefs(args: JsValue[]): void {
  for (const a of args) if (a instanceof JsRef) a.release();
}

function newObject(engine: Engine): JsRef {
  return engine.evaluate('({})', { kind: 'expression', asRef: true }) as JsRef;
}

const TRANSFORMATION_FACTORY = `(function (stub) {
  var p = {};
  p.rotate = function (turns) {
    this[0] += (this[0] ? ' ' : '') + 'rotate(' + Number(turns) + 'turn)';
    return this;
  };
  function stubbed(name) {
    return function () {
      stub(name, Array.prototype.slice.call(arguments));
      return this;
    };
  }
  p.translate = stubbed('translate');
  p.scale = stubbed('scale');
  p.skew = stubbed('skew');
  p.apply = function () {
    if (arguments.length === 0) throw new TypeError('transformation().apply needs arguments');
    stub('apply', Array.prototype.slice.call(arguments));
  };
  function noValue() {
    throw new TypeError('a transformation has no string or number value');
  }
  Object.defineProperty(p, 'toString', { value: noValue });
  Object.defineProperty(p, 'valueOf', { value: noValue });
  return function () {
    var t = Object.create(p);
    t[0] = '';
    return t;
  };
})`;

/** A function that makes transformation objects; `stub` receives the calls to their stubbed methods. */
function makeTransformationFactory(engine: Engine, stub: (name: string, args: JsValue[]) => void): JsRef {
  const holder = newObject(engine);
  try {
    engine.defineFunction(holder, 'stub', (name, args) => stub(String(name), Array.isArray(args) ? args : []));
    const stubFn = engine.get(holder, 'stub', { asRef: true }) as JsRef;
    const outer = engine.evaluate(TRANSFORMATION_FACTORY, { kind: 'expression', asRef: true }) as JsRef;
    try {
      return engine.call(outer, [stubFn], { asRef: true }) as JsRef;
    } finally {
      outer.release();
      stubFn.release();
    }
  } finally {
    holder.release();
  }
}

/** The CSS transform in a transformation object, as a native receives it (its own properties copied). */
function transformText(v: JsValue): string | undefined {
  if (typeof v !== 'object' || v === null || v instanceof JsRef || Array.isArray(v) || v instanceof Uint8Array) {
    return undefined;
  }
  const keys = Object.keys(v);
  const css = (v as Record<string, JsValue>)[0];
  return keys.length === 1 && keys[0] === '0' && typeof css === 'string' ? css : undefined;
}

export function installNatives(ctx: NativeContext): void {
  const { engine, storage, files, host, log } = ctx;
  const g = engine.global;

  // $: resources
  const dollar = newObject(engine);
  engine.defineFunction(dollar, 'get', (path, cb) => {
    const value = host.getResource(String(path));
    // Without a value the resource has no content, and the watch does not call the handler.
    if (cb instanceof JsRef) {
      if (value !== undefined) host.defer(`$.get callback`, cb, [value]);
      else cb.release();
    }
    // On the watch $.get returns true; the value only reaches the handler.
    return true;
  });
  engine.defineFunction(dollar, 'put', (path, value, cb, ...rest) => {
    host.putResource(String(path), value instanceof JsRef ? undefined : value);
    dropRefs([value, ...rest]);
    if (cb instanceof JsRef) host.defer(`$.put callback`, cb, []);
  });
  engine.defineFunction(dollar, 'subscribe', (path, fn) =>
    host.subscribe(String(path), fn instanceof JsRef ? fn : undefined),
  );
  engine.defineFunction(dollar, 'unsubscribe', (token) => {
    if (typeof token === 'number') host.unsubscribe(token);
  });
  engine.set(g, '$', dollar);
  dollar.release();

  // Timers on the simulated clock.
  const timer = (repeat: boolean) => (fn: JsValue, ms: JsValue, ...rest: JsValue[]) => {
    dropRefs(rest);
    if (!(fn instanceof JsRef)) return undefined;
    return host.setTimer(fn, typeof ms === 'number' && ms > 0 ? ms : 0, repeat);
  };
  const clear = (id: JsValue) => {
    if (typeof id === 'number') host.clearTimer(id);
  };
  engine.defineFunction(g, 'setTimeout', timer(false));
  engine.defineFunction(g, 'setInterval', timer(true));
  engine.defineFunction(g, 'clearTimeout', clear);
  engine.defineFunction(g, 'clearInterval', clear);

  if (storage) {
    const ls = newObject(engine);
    engine.defineFunction(ls, 'getItem', (key) => storage.getItem(String(key)));
    engine.defineFunction(ls, 'setItem', (key, value) => {
      storage.setItem(String(key), value instanceof JsRef ? 'function' : String(value));
      dropRefs([value]);
    });
    engine.defineFunction(ls, 'getObject', (key) => storage.getObject(String(key)));
    engine.defineFunction(ls, 'setObject', (key, value) => {
      storage.setObject(String(key), value);
      dropRefs([value]);
    });
    engine.set(g, 'localStorage', ls);
    ls.release();
  }

  // evalFile('{file_path}/extN.js'): compiles a package file as an expression and returns its value.
  engine.defineFunction(g, 'evalFile', (path) => {
    const name = String(path).split('/').pop() ?? '';
    if (!/^ext.*\.js$/.test(name)) throw new Error(`evalFile: file name must start with "ext": ${String(path)}`);
    const bytes = files.get(name);
    if (!bytes) throw new Error(`evalFile: ${name} is not in the package`);
    const value = engine.evaluate(bytes, { kind: 'expression', name, asRef: true });
    if (value instanceof JsRef) engine.releaseLater(value);
    return value;
  });

  // appConn: BLE, the watch's rules (ble.ts) over the app's peripheral.
  const conn = newObject(engine);
  // connect keeps only its handler; the other calls keep no argument.
  engine.defineFunction(conn, 'connect', (zapp, handler, ...rest) => {
    try {
      return host.ble.connect(handler, rest);
    } finally {
      dropRefs([zapp, ...rest]);
    }
  });
  const keepNone = (f: (...args: JsValue[]) => void) => (...args: JsValue[]) => {
    try {
      f(...args);
    } finally {
      dropRefs(args);
    }
  };
  engine.defineFunction(
    conn,
    'regUuid',
    keepNone((id, charId, service, characteristic) => host.ble.regUuid(id, charId, service, characteristic)),
  );
  engine.defineFunction(conn, 'enaCharNotf', keepNone((id, charId) => host.ble.enaCharNotf(id, charId)));
  engine.defineFunction(conn, 'readChar', keepNone((id, charId) => host.ble.readChar(id, charId)));
  engine.defineFunction(conn, 'writeChar', keepNone((id, charId, data) => host.ble.writeChar(id, charId, data)));
  engine.set(g, 'appConn', conn);
  conn.release();
  engine.set(g, 'enabledZappId', 0);

  // Variables of the watch's own scripts. Power save is never on; App keeps batteryLevel up to date.
  engine.set(g, 'powersave', false);
  engine.set(g, 'batteryLevel', 0);

  engine.defineFunction(g, 'trace', (...args) => {
    log('trace', args.map((a) => (typeof a === 'string' ? a : describe(a))).join(' '));
    dropRefs(args);
  });
  // As on the watch: the arguments run together, strings as they are, numbers with three decimals
  // (systemEvent('done ', 1) logs "done 1.000"), cut at 53 characters.
  engine.defineFunction(g, 'systemEvent', (...args) => {
    const text = (a: JsValue) => (typeof a === 'string' ? a : typeof a === 'number' ? a.toFixed(3) : describe(a));
    log('systemEvent', args.map(text).join('').slice(0, 53));
    dropRefs(args);
  });

  // translate returns the view mode, or its text, approximately; formatValue uses the app's formats
  // (format.ts), and for a format they do not know returns the value as text, so apps get strings of a
  // realistic size.
  engine.defineFunction(g, 'translate', (text) => {
    if (text === '[viewMode]') return String(host.viewMode);
    log('approximated', `translate(${describe(text)})`);
    return typeof text === 'string' ? text : String(text);
  });
  engine.defineFunction(g, 'formatValue', (...args) => {
    const [value, format] = args;
    dropRefs(args);
    const text = typeof format === 'string' && !(value instanceof JsRef) ? host.format(value, format) : undefined;
    if (text !== undefined) return text;
    log('approximated', `formatValue(${args.map(describe).join(', ')})`);
    return typeof value === 'number' ? String(Math.round(value * 100) / 100) : String(value);
  });

  // control(target, 'REFRESH') rebuilds canvases; other commands are not simulated.
  engine.defineFunction(g, 'control', (target, command, ...rest) => {
    dropRefs(rest);
    if (!host.control(String(target), String(command))) {
      log('unimplemented', `control(${[target, command, ...rest].map(describe).join(', ')})`);
    }
  });

  // unload('_cm') reloads the view; other views are not simulated.
  engine.defineFunction(g, 'unload', (...args) => {
    dropRefs(args);
    if (!host.unload(String(args[0]))) log('unimplemented', `unload(${args.map(describe).join(', ')})`);
  });

  // Display calls: recorded in host.ui; nothing is drawn.
  const text = (v: JsValue) => (typeof v === 'string' ? v : describe(v));
  engine.defineFunction(g, 'setText', (target, value, ...rest) => {
    log('ui', `setText(${[target, value, ...rest].map(describe).join(', ')})`);
    dropRefs([target, value, ...rest]);
    host.ui.setText(text(target), text(value));
  });
  engine.defineFunction(g, 'setStyle', (target, property, value, ...rest) => {
    const style = transformText(value) ?? value;
    log('ui', `setStyle(${[target, property, style, ...rest].map(describe).join(', ')})`);
    dropRefs([target, property, value, ...rest]);
    host.ui.setStyle(text(target), text(property), text(style));
  });
  engine.defineFunction(g, 'setVis', (target, visible, ...rest) => {
    log('ui', `setVis(${[target, visible, ...rest].map(describe).join(', ')})`);
    const visibility = visible ? 'VISIBLE' : 'HIDDEN';
    dropRefs([target, visible, ...rest]);
    host.ui.setStyle(text(target), 'visibility', visibility);
  });
  // gaugeControl(target, value, unit, id, unit, id, ...): turns the elements with these ids in the target, or
  // without an id the target itself. The value 'local' is the local time.
  engine.defineFunction(g, 'gaugeControl', (target, value, ...units) => {
    const call = `gaugeControl(${[target, value, ...units].map(describe).join(', ')})`;
    log('ui', call);
    dropRefs([target, value, ...units]);
    const number = value === 'local' ? host.getResource('/Dev/Time/LocalTime') : value;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      log('unimplemented', `${call}: the value is not a number`);
      return;
    }
    if (units.length === 0) units = ['radian'];
    for (let i = 0; i < units.length; i += 2) {
      const turns = TURNS[text(units[i])]?.(number);
      if (turns === undefined) {
        log('unimplemented', `${call}: unit ${describe(units[i])}`);
        continue;
      }
      const id = units[i + 1];
      const turned = id === undefined ? text(target) : `${text(target)} #${text(id)}`;
      host.ui.rotate(turned, turns * 360);
    }
  });
  // transformation(): a new object each call. Its methods but apply return the object, so calls chain. Its
  // property 0 holds the CSS transform that rotate builds. As on the watch, turning it into a string or
  // number, or apply without arguments, throws a TypeError. translate, scale, skew and apply are stubs;
  // apply returns undefined. Made on the first call, so apps that never call it use no memory for it.
  let createTransformation: JsRef | undefined;
  engine.defineFunction(g, 'transformation', (...args) => {
    dropRefs(args);
    createTransformation ??= makeTransformationFactory(engine, (name, stubArgs) => {
      log('unimplemented', `transformation().${name}(${stubArgs.map(describe).join(', ')})`);
      dropRefs(stubArgs);
    });
    const t = engine.call(createTransformation, [], { asRef: true }) as JsRef;
    engine.releaseLater(t);
    return t;
  });
  // getStyle('css:.c-green', 'color'): the value in the CSS rules for that selector. An element's style
  // (getStyle('#id', ...)) depends on its layout and is not simulated.
  engine.defineFunction(g, 'getStyle', (...args) => {
    dropRefs(args);
    const [target, property] = args;
    const call = `getStyle(${args.map(describe).join(', ')})`;
    if (typeof target !== 'string' || !target.startsWith('css:')) {
      log('unimplemented', call);
      return undefined;
    }
    const value = host.cssValue(target.slice(4), text(property));
    log('ui', `${call} = ${describe(value)}`);
    return value;
  });
  for (const name of UI_COMMANDS) {
    engine.defineFunction(g, name, (target, ...rest) => {
      log('ui', `${name}(${[target, ...rest].map(describe).join(', ')})`);
      dropRefs([target, ...rest]);
      host.ui.command(name, text(target), rest.filter((a) => !(a instanceof JsRef)));
    });
  }

  for (const name of STUBS) {
    engine.defineFunction(g, name, (...args) => {
      log('unimplemented', `${name}(${args.map(describe).join(', ')})`);
      dropRefs(args);
    });
  }

  engine.evaluate('delete this.Date; delete this.JSON; delete this.RegExp;', { name: 'natives' });
}
