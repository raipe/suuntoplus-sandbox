// Resource values the host provides to an app: what $.get and $.subscribe read, and what feeds the
// manifest inputs. A value can be fixed, or a function of the simulated time.
import type { JsValue } from '../engine/engine.ts';

/** A resource value, or a function computing it from the simulated time (ms since the app was loaded). */
export type ResourceValue = JsValue | ((timeMs: number) => JsValue);

/** When an app starts by default: 2026-06-01T08:00:00Z, in seconds since 1970. */
export const DEFAULT_START_TIME = 1780300800;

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

/**
 * Plausible values for what the watch knows with or without an exercise: activity of the day, weather, sleep,
 * altitude. Sunrise and sunset are on the day of `startTime`, a local time in seconds since 1970 (default
 * DEFAULT_START_TIME). A new object on every call.
 */
export function watchResources(startTime = DEFAULT_START_TIME): Record<string, ResourceValue> {
  const midnight = Math.floor(startTime / 86400) * 86400;
  const celsius = (degrees: number) => degrees + 273.15;
  const kcal = (energy: number) => energy * 4184;
  const forecast: Record<string, ResourceValue> = {};
  for (let hour = 0; hour < 24; hour++) {
    forecast[`/Weather/Future/${hour}.temp`] = celsius(Math.round(3 + 4 * Math.sin(hour / 4)));
    forecast[`/Weather/Future/${hour}.weatherType`] = Math.floor(hour / 3) % 4;
  }
  return {
    '/Activity/ActivityMonitor/StepsCount': 6420,
    '/Settings/User/Target/Steps': 10000,
    '/Activity/TrainingLab/Daily/ActiveEnergy': kcal(380),
    '/Settings/User/Target/Energy': kcal(500),
    '/Activity/TrainingLab/StressBalance': 72,
    '/Activity/History/Total/0/Duration': 4.5 * 3600,
    '/Daily/Sleep/0/Duration': 7.4 * 3600,
    '/Settings/User/Target/Sleep': 8 * 3600,
    '/Device/Measurement/Temperature.Measurement': celsius(21),
    '/Fusion/Altitude': 20,
    '/Fusion/Altitude/SeaLevelPressure': 101800,
    '/Fusion/Altitude/PressureTrend': 1,
    '/Outdoor/StormAlarm/Status': 0,
    '/Multiple/AlarmClock/Status': 0,
    '/Outdoor/Sunrise/Today': midnight + 9 * 3600 + 20 * 60,
    '/Outdoor/Sunset/Today': midnight + 15 * 3600 + 15 * 60,
    '/Weather/Current/ValidWeatherData.temp': celsius(3),
    ...forecast,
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
