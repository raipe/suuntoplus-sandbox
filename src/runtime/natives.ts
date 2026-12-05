// Functions the watch provides to main.js.
//
// Implemented: localStorage (getItem, setItem, getObject, setObject), evalFile, trace, systemEvent.
// Everything else in the SuuntoPlus reference is installed as a stub that records the call and returns
// undefined (or a plausible value where apps depend on one), so apps run and the report shows what
// they needed.
import { Engine, JsRef, type JsValue } from '../engine/engine.ts';
import type { AppStorage } from './storage.ts';

export type LogKind = 'trace' | 'systemEvent' | 'unimplemented' | 'error';

export interface LogEntry {
  kind: LogKind;
  text: string;
  /** The callback running when the entry was made, if any. */
  callback?: string;
}

export interface NativeContext {
  engine: Engine;
  storage: AppStorage;
  files: Map<string, Uint8Array>;
  log(kind: LogKind, text: string): void;
}

/** Native functions from the SuuntoPlus reference that are not implemented yet. */
const STUBS = [
  'unload',
  'playIndication',
  'setText',
  'open',
  'close',
  'previous',
  'next',
  'first',
  'last',
  'select',
  'navigate',
  'control',
  'setStyle',
  'getStyle',
  'gaugeControl',
  'setTimeout',
  'clearTimeout',
] as const;

function describe(v: JsValue): string {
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

export function installNatives(ctx: NativeContext): void {
  const { engine, storage, files, log } = ctx;
  const g = engine.global;

  // localStorage
  const ls = engine.evaluate('({})', { kind: 'expression', asRef: true }) as JsRef;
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

  engine.defineFunction(g, 'trace', (...args) => {
    log('trace', args.map((a) => (typeof a === 'string' ? a : describe(a))).join(' '));
    dropRefs(args);
  });
  engine.defineFunction(g, 'systemEvent', (...args) => {
    log('systemEvent', args.map(describe).join(' '));
    dropRefs(args);
  });

  // translate and formatValue return text; return something usable until they are implemented.
  engine.defineFunction(g, 'translate', (text) => {
    log('unimplemented', `translate(${describe(text)})`);
    return typeof text === 'string' ? text : String(text);
  });
  engine.defineFunction(g, 'formatValue', (...args) => {
    log('unimplemented', `formatValue(${args.map(describe).join(', ')})`);
    dropRefs(args);
    return args.length > 1 ? String(args[1]) : '';
  });

  for (const name of STUBS) {
    engine.defineFunction(g, name, (...args) => {
      log('unimplemented', `${name}(${args.map(describe).join(', ')})`);
      dropRefs(args);
    });
  }

  // $: resources (get, put, subscribe, unsubscribe). Stubs until resources are implemented.
  const dollar = engine.evaluate('({})', { kind: 'expression', asRef: true }) as JsRef;
  for (const name of ['get', 'put', 'subscribe', 'unsubscribe']) {
    engine.defineFunction(dollar, name, (...args) => {
      log('unimplemented', `$.${name}(${args.map(describe).join(', ')})`);
      dropRefs(args);
    });
  }
  engine.set(g, '$', dollar);
  dollar.release();
}
