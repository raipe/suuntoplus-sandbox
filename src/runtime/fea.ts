// The app package (.fea; .dev for device apps): a zip built by the SuuntoPlus build library.
//
//   main.js       minified: "// <mask>" line, top-level vars, then `return function(_e,_,_d){...}`
//   manifest.jsn  the manifest (compact JSON)
//   *.xml         compiled templates
//   ext*.js       files for evalFile
//   data.jsn      initial localStorage (the app's data.json), optional
import { readZip } from './zip.ts';

/** Callbacks a SuuntoPlus app can implement, with the event codes the minified dispatcher uses. */
export const CALLBACKS = {
  evaluate: 1,
  onLoad: 2,
  onLap: 4,
  onAutoLap: 8,
  onInterval: 16,
  onPoolLength: 32,
  onExerciseStart: 128,
  onExercisePause: 256,
  onExerciseContinue: 512,
  onExerciseEnd: 1024,
  onActivityChange: 2048,
  getUserInterface: 4096,
  getSummaryOutputs: 8192,
  onEvent: 16384,
  onAccelerometer: 32768,
  getLapInfo: 65536,
} as const;

export type CallbackName = keyof typeof CALLBACKS;

export interface ManifestInput {
  name: string;
  /** Resource path, such as "Dev/Time". */
  source: string;
  type: 'get' | 'subscribe' | 'critical';
}

export interface ManifestOutput {
  name: string;
  format?: string;
  log?: boolean;
  inverted?: boolean;
  shownName?: string;
}

export interface Manifest {
  name: string;
  version?: string;
  author?: string;
  description?: string;
  type?: string;
  usage?: string;
  modificationTime?: number;
  in?: ManifestInput[];
  out?: ManifestOutput[];
  template?: { name: string }[];
  [key: string]: unknown;
}

export interface FeaPackage {
  manifest: Manifest;
  /** The minified main.js. */
  mainJs: Uint8Array;
  /** Callbacks main.js implements (from its first line). */
  callbacks: CallbackName[];
  /** Initial localStorage (data.jsn), if the package has one. */
  data?: Record<string, unknown>;
  /** All files in the package, by name. */
  files: Map<string, Uint8Array>;
}

const decoder = new TextDecoder();

function parseJson(files: Map<string, Uint8Array>, name: string): unknown {
  const bytes = files.get(name);
  if (!bytes) return undefined;
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (e) {
    throw new Error(`${name}: invalid JSON (${(e as Error).message})`, { cause: e });
  }
}

/** The callbacks encoded in the "// <mask>" first line of a minified main.js. */
export function callbacksFromMask(mask: number): CallbackName[] {
  return (Object.keys(CALLBACKS) as CallbackName[]).filter((name) => (mask & CALLBACKS[name]) !== 0);
}

/** Reads a .fea package. */
export async function readFea(bytes: Uint8Array): Promise<FeaPackage> {
  const files = await readZip(bytes);
  const manifest = (parseJson(files, 'manifest.jsn') ?? parseJson(files, 'manifest.json')) as Manifest | undefined;
  if (!manifest) throw new Error('package has no manifest.jsn');
  const mainJs = files.get('main.js');
  if (!mainJs) throw new Error('package has no main.js');
  const firstLine = decoder.decode(mainJs.subarray(0, 64)).split('\n', 1)[0] ?? '';
  const mask = /^\/\/\s*(\d+)\s*$/.exec(firstLine);
  if (!mask) throw new Error('main.js is not minified (no "// <mask>" first line); build the app into a .fea first');
  const data = parseJson(files, 'data.jsn') as Record<string, unknown> | undefined;
  return { manifest, mainJs, callbacks: callbacksFromMask(Number(mask[1])), data, files };
}
