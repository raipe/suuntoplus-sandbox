// Resource values the host provides to an app: what $.get and $.subscribe read, and what feeds the
// manifest inputs. A value can be fixed, or a function of the simulated time.
import type { JsValue } from '../engine/engine.ts';

/** A resource value, or a function computing it from the simulated time (ms since the app was loaded). */
export type ResourceValue = JsValue | ((timeMs: number) => JsValue);

/** Canonical form of a resource path: leading "/", `{zapp_index}` replaced with 0 (this app's index). */
export function normalizePath(path: string): string {
  const p = path.trim().replace(/\{zapp_index\}/g, '0');
  return p.startsWith('/') ? p : '/' + p;
}

/** Plausible values for common resources: a steady run with a gently varying heart rate. A new object on every call. */
export function exerciseResources(): Record<string, ResourceValue> {
  return {
    '/Activity/Move/-1/HeartRate/Current': (ms: number) => Math.round(135 + 10 * Math.sin(ms / 30000)) / 60,
    '/Activity/Current/Speed': 3.2,
    '/Settings/Activity/Current/ActivityID': 3, // running
    '/Activity/Current/Altitude': 20,
    '/Activity/Move/-1/Distance/Current': (ms: number) => Math.round(3.2 * (ms / 1000)),
    '/Activity/Move/-1/Duration/Current': (ms: number) => Math.floor(ms / 1000),
    // Suunto HQ, Vantaa
    '/Fusion/Location/GeoCoordinates': { latitude: 602721132, longitude: 249728867, altitude: 20 },
  };
}

export class Resources {
  private readonly values = new Map<string, ResourceValue>();
  private readonly onChange: (path: string) => void;

  /** @internal Created by App, which is told about every change. */
  constructor(onChange: (path: string) => void) {
    this.onChange = onChange;
  }

  /** Sets a value (or a function of time). Subscribers are notified when the value changes. */
  set(path: string, value: ResourceValue): void {
    const p = normalizePath(path);
    this.values.set(p, value);
    this.onChange(p);
  }

  /** Removes a value: reads then get no content. */
  delete(path: string): void {
    const p = normalizePath(path);
    if (this.values.delete(p)) this.onChange(p);
  }

  has(path: string): boolean {
    return this.values.has(normalizePath(path));
  }

  /** The value at a simulated time; undefined if not set. */
  get(path: string, timeMs: number): JsValue {
    const v = this.values.get(normalizePath(path));
    return typeof v === 'function' ? v(timeMs) : v;
  }

  /** Paths whose value is a function of time. */
  dynamicPaths(): string[] {
    return [...this.values].filter(([, v]) => typeof v === 'function').map(([p]) => p);
  }

  paths(): string[] {
    return [...this.values.keys()];
  }
}
