// Value formats: what an eval element (outputFormat) or formatValue() makes of a value.
//
// Named formats (Count_Threedigits, Speed_Threedigits, Duration_Training, ...) are not defined here: a
// Formatter formats with the FormatSpec it is given. Each named format has an input unit and, per unit
// system, ranges: the first range whose limit the value (converted to the range's unit) does not exceed
// formats it, with a number of decimals or a duration pattern. For example:
//
//   { name: 'Speed_Threedigits', inputUnit: 'm/s',
//     metric: [{ limit: 99.95, unit: 'km/h', decimals: 1 }, { limit: 999.5, unit: 'km/h', decimals: 0 }],
//     imperial: [{ limit: 999.5, unit: 'mi/h', decimals: 0 }] }
//   { name: 'Duration_Fourdigits', inputUnit: 's',
//     metric: [{ limit: 60, pattern: 'ss.f' }, { limit: 3600, pattern: "mm'ss" }], imperial: [...] }
//
// Units are the names in UNITS and PACE below (m, km, mi, m/s, km/h, s/km, Hz, bpm, K, °C, ...); a
// pair convert() does not know, or of different kinds, is left unconverted.
//
// Patterns: h, m, s (hh, mm, ss padded to two digits), f (tenths of a second); the largest unit holds the
// whole value (hours are not wrapped at 24). "?" marks a time of day (the value is taken modulo a day);
// "!" ("inclusive value") is accepted and has no further effect here. Other characters are literal.
//
// Limits are inclusive and compared with the value's magnitude; a value beyond the last range uses the
// last range; durations are truncated, numbers rounded.
// Also: "keyValue 0=Metric!|1=Imperial!" (a trailing "!" is dropped) and token formats on a value in
// seconds: "time HH:mm" is a time of day (as "?"), "duration mm'ss" a duration. In these, H is the same
// as h: hours of a 24-hour clock.
import type { JsValue } from '../engine/engine.ts';

export type UnitSystem = 'metric' | 'imperial';

export interface FormatRange {
  /** Inclusive upper limit, in `unit` (or the input unit); Infinity if none. */
  limit: number;
  /** Unit the value is converted to ("km/h", "s/km", ...; see convert). */
  unit?: string;
  /** Decimals of a number. */
  decimals?: number;
  /** Duration or time-of-day pattern, such as "!h:mm'ss" or "?h:mm". */
  pattern?: string;
  /** A plus sign on positive values. */
  signed?: boolean;
}

export interface NamedFormat {
  name: string;
  /** Unit of the input value ("m/s", "s", ...); without one, the value is used as it is. */
  inputUnit?: string;
  metric: FormatRange[];
  imperial: FormatRange[];
}

/** Named formats by name. */
export type FormatSpec = Map<string, NamedFormat>;

export interface Formatted {
  text: string;
  /** Unit of the text, for a <postfix> element; absent for durations and plain numbers. */
  unit?: string;
}

// ---- units ----

interface UnitDef {
  dim: string;
  /** SI value of 1 of this unit (for °C/°F: scale of an offset scale). */
  factor: number;
  offset?: number;
}

const UNITS: Record<string, UnitDef> = {
  // length (m)
  m: { dim: 'length', factor: 1 },
  km: { dim: 'length', factor: 1000 },
  cm: { dim: 'length', factor: 0.01 },
  ft: { dim: 'length', factor: 0.3048 },
  kft: { dim: 'length', factor: 304.8 },
  in: { dim: 'length', factor: 0.0254 },
  yd: { dim: 'length', factor: 0.9144 },
  mi: { dim: 'length', factor: 1609.344 },
  nmi: { dim: 'length', factor: 1852 },
  // time (s)
  s: { dim: 'time', factor: 1 },
  ms: { dim: 'time', factor: 0.001 },
  h: { dim: 'time', factor: 3600 },
  // speed (m/s)
  'm/s': { dim: 'speed', factor: 1 },
  'km/h': { dim: 'speed', factor: 1 / 3.6 },
  'mi/h': { dim: 'speed', factor: 0.44704 },
  kn: { dim: 'speed', factor: 1852 / 3600 },
  'ft/s': { dim: 'speed', factor: 0.3048 },
  'm/min': { dim: 'speed', factor: 1 / 60 },
  'ft/min': { dim: 'speed', factor: 0.3048 / 60 },
  'm/h': { dim: 'speed', factor: 1 / 3600 },
  'ft/hour': { dim: 'speed', factor: 0.3048 / 3600 },
  // frequency (Hz)
  Hz: { dim: 'frequency', factor: 1 },
  bpm: { dim: 'frequency', factor: 1 / 60 },
  rpm: { dim: 'frequency', factor: 1 / 60 },
  spm: { dim: 'frequency', factor: 1 / 60 },
  // angle (rad)
  rad: { dim: 'angle', factor: 1 },
  deg: { dim: 'angle', factor: Math.PI / 180 },
  mil: { dim: 'angle', factor: (2 * Math.PI) / 6400 },
  // pressure (Pa)
  Pa: { dim: 'pressure', factor: 1 },
  hPa: { dim: 'pressure', factor: 100 },
  bar: { dim: 'pressure', factor: 1e5 },
  inHg: { dim: 'pressure', factor: 3386.389 },
  psi: { dim: 'pressure', factor: 6894.757 },
  // energy (J)
  J: { dim: 'energy', factor: 1 },
  kcal: { dim: 'energy', factor: 4184 },
  // temperature (K)
  K: { dim: 'temperature', factor: 1 },
  '°C': { dim: 'temperature', factor: 1, offset: 273.15 },
  '°F': { dim: 'temperature', factor: 5 / 9, offset: 459.67 },
  // volume (m^3) and flow (l/min)
  'm^3': { dim: 'volume', factor: 1 },
  l: { dim: 'volume', factor: 0.001 },
  'l/min': { dim: 'flow', factor: 1 },
  'cuft/min': { dim: 'flow', factor: 28.316846592 },
  // mass (kg)
  kg: { dim: 'mass', factor: 1 },
  lb: { dim: 'mass', factor: 0.45359237 },
};

/** Pace units: time per distance, from a speed. */
const PACE: Record<string, { distance: number; label: string }> = {
  's/km': { distance: 1000, label: '/km' },
  's/mi': { distance: 1609.344, label: '/mi' },
  's/500m': { distance: 500, label: '/500m' },
  's/100m': { distance: 100, label: '/100m' },
  's/100yd': { distance: 91.44, label: '/100yd' },
};

/** Converts between units; a pair it does not know (or of different kinds) is left unconverted. */
export function convert(value: number, from: string | undefined, to: string | undefined): number {
  if (!from || !to || from === to) return value;
  const pace = PACE[to];
  const src = UNITS[from];
  if (pace) {
    if (!src || src.dim !== 'speed') return value;
    return pace.distance / (value * src.factor);
  }
  const dst = UNITS[to];
  if (!src || !dst || src.dim !== dst.dim) return value;
  const si = (value + (src.offset ?? 0)) * src.factor;
  return si / dst.factor - (dst.offset ?? 0);
}

/** The unit as a <postfix> shows it. */
function unitLabel(unit: string): string {
  return PACE[unit]?.label ?? (unit === 'deg' ? '°' : unit);
}

// ---- patterns ----

/** Formats seconds with a pattern such as "!h:mm'ss", "mm'ss.f" or "?h:mm". */
export function formatPattern(seconds: number, pattern: string): string {
  const timeOfDay = pattern.includes('?');
  const tokens = pattern.replace(/[!?]/g, '').match(/h+|m+|s+|f+|[^hmsf]+/g) ?? [];
  const negative = !timeOfDay && seconds < 0;
  const total = timeOfDay ? ((seconds % 86400) + 86400) % 86400 : Math.abs(seconds);
  const tenths = Math.floor(total * 10 + 1e-6);
  const secs = Math.floor(tenths / 10);
  const has = (c: string) => tokens.some((t) => t[0] === c);
  const hours = Math.floor(secs / 3600);
  const minutes = has('h') ? Math.floor(secs / 60) % 60 : Math.floor(secs / 60);
  const sec = has('h') || has('m') ? secs % 60 : secs;
  const fields: Record<string, number> = { h: hours, m: minutes, s: sec, f: tenths % 10 };
  const out = tokens
    .map((t) => {
      const v = fields[t[0]!];
      if (v === undefined) return t;
      return t[0] === 'f' ? String(v) : String(v).padStart(t.length, '0');
    })
    .join('');
  return negative ? `-${out}` : out;
}

// ---- formatting ----

/**
 * The value in a range's terms: converted to its unit; for a duration pattern without a unit, in
 * seconds (an input in ms is converted; limits of such ranges are in seconds too).
 */
function rangeValue(value: number, f: NamedFormat, r: FormatRange): number {
  if (r.unit) return convert(value, f.inputUnit, r.unit);
  if (r.pattern !== undefined && f.inputUnit && UNITS[f.inputUnit]?.dim === 'time') {
    return convert(value, f.inputUnit, 's');
  }
  return value;
}

function withUnit(text: string, unit: string | undefined): Formatted {
  return unit ? { text, unit } : { text };
}

function roundText(value: number, decimals: number, signed: boolean): string {
  const text = value.toFixed(decimals);
  return signed && value > 0 && Number(text) !== 0 ? `+${text}` : text;
}

export class Formatter {
  readonly spec: FormatSpec;
  readonly unitSystem: UnitSystem;

  constructor(spec: FormatSpec = new Map(), unitSystem: UnitSystem = 'metric') {
    this.spec = spec;
    this.unitSystem = unitSystem;
  }

  /** Formats a value; undefined if the format is unknown or the value cannot be shown with it. */
  format(value: JsValue, format: string): Formatted | undefined {
    const f = format.trim();
    const named = this.spec.get(f);
    if (named) return typeof value === 'number' ? this.formatNamed(value, named) : undefined;
    if (f.startsWith('keyValue ')) return this.formatKeyValue(value, f.slice(9));
    const token = /^(time|duration)\s+(.+)$/.exec(f);
    if (token && typeof value === 'number' && Number.isFinite(value)) {
      const pattern = token[2]!.replace(/\\'/g, "'").replace(/H/g, 'h');
      return { text: formatPattern(value, token[1] === 'time' ? `?${pattern}` : pattern) };
    }
    return undefined;
  }

  private formatNamed(value: number, f: NamedFormat): Formatted | undefined {
    const ranges = this.unitSystem === 'imperial' ? f.imperial : f.metric;
    if (ranges.length === 0 || !Number.isFinite(value)) return undefined;
    const chosen = ranges.find((r) => Math.abs(rangeValue(value, f, r)) <= r.limit) ?? ranges.at(-1)!;
    const v = rangeValue(value, f, chosen);
    if (!Number.isFinite(v)) return undefined;
    if (chosen.pattern !== undefined) {
      // rangeValue gives seconds, or seconds per distance for a pace; other time units convert to seconds.
      const seconds = chosen.unit && UNITS[chosen.unit]?.dim === 'time' ? convert(v, chosen.unit, 's') : v;
      const paceUnit = chosen.unit && PACE[chosen.unit] ? unitLabel(chosen.unit) : undefined;
      return withUnit(formatPattern(seconds, chosen.pattern), paceUnit);
    }
    const unit = chosen.unit ?? f.inputUnit;
    return withUnit(roundText(v, chosen.decimals ?? 0, chosen.signed ?? false), unit ? unitLabel(unit) : undefined);
  }

  private formatKeyValue(value: JsValue, map: string): Formatted | undefined {
    for (const pair of map.split('|')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      if (pair.slice(0, eq).trim() === String(value)) return { text: pair.slice(eq + 1).replace(/!$/, '') };
    }
    return undefined;
  }
}
