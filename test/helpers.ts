import { App, CALLBACKS, type CallbackName, type FeaPackage, type Manifest } from '../src/index.ts';

const encoder = new TextEncoder();

/** A package from a minified-style dispatcher body, for targeted tests. */
export function pkg(callbacks: CallbackName[], body: string, manifest: Partial<Manifest> = {}, files: Record<string, string> = {}): FeaPackage {
  const mask = callbacks.reduce((m, c) => m | CALLBACKS[c], 0);
  const mainJs = encoder.encode(`// ${mask}\n${body}`);
  const all = new Map(Object.entries(files).map(([k, v]) => [k, encoder.encode(v)]));
  all.set('main.js', mainJs);
  return { manifest: { name: 'test', ...manifest }, mainJs, callbacks, files: all };
}

/** The text of every trace the app logged. */
export const traces = (app: App) => app.log.filter((e) => e.kind === 'trace').map((e) => e.text);
