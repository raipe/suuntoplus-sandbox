// Binary encoding of values crossing the host/engine boundary. Mirrors "Value encoding" in native/engine.c.

/** A reference to a value that lives in the engine heap (an object or function). */
export interface JsRefLike {
  readonly id: number;
}

/** A value passed between the host and the engine. Objects and arrays are copied; refs are not. */
export type JsValue =
  | undefined
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | JsRefLike
  | JsValue[]
  | { [key: string]: JsValue };

export const Tag = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  number: 4,
  string: 5,
  array: 6,
  object: 7,
  ref: 8,
  bytes: 9,
} as const;

const MAX_DEPTH = 32;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class Writer {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  length = 0;
  private readonly isRef: (v: object) => v is JsRefLike;

  constructor(isRef: (v: object) => v is JsRefLike) {
    this.isRef = isRef;
  }

  private ensure(n: number): void {
    if (this.length + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.length + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.length++] = v;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.length, v, true);
    this.length += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.length, v, true);
    this.length += 8;
  }

  raw(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.length);
    this.length += bytes.length;
  }

  /** Length-prefixed UTF-8, as used for strings and object keys. */
  string(s: string): void {
    const b = encoder.encode(s);
    this.u32(b.length);
    this.raw(b);
  }

  value(v: JsValue, depth = 0): void {
    if (depth > MAX_DEPTH) throw new RangeError('value nested too deeply (or cyclic)');
    if (v === undefined) return this.u8(Tag.undefined);
    if (v === null) return this.u8(Tag.null);
    switch (typeof v) {
      case 'boolean':
        return this.u8(v ? Tag.true : Tag.false);
      case 'number':
        this.u8(Tag.number);
        return this.f64(v);
      case 'string':
        this.u8(Tag.string);
        return this.string(v);
      case 'object':
        break;
      default:
        throw new TypeError(`cannot pass a ${typeof v} to the engine`);
    }
    if (this.isRef(v)) {
      this.u8(Tag.ref);
      return this.u32(v.id);
    }
    if (v instanceof Uint8Array) {
      this.u8(Tag.bytes);
      this.u32(v.length);
      return this.raw(v);
    }
    if (Array.isArray(v)) {
      this.u8(Tag.array);
      this.u32(v.length);
      for (const item of v) this.value(item, depth + 1);
      return;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('only plain objects, arrays, Uint8Arrays and engine references can be passed to the engine');
    }
    const entries = Object.entries(v as { [key: string]: JsValue });
    this.u8(Tag.object);
    this.u32(entries.length);
    for (const [key, item] of entries) {
      this.string(key);
      this.value(item, depth + 1);
    }
  }

  bytes(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }
}

export class Reader {
  private readonly buf: Uint8Array;
  private readonly view: DataView;
  private readonly end: number;
  private readonly makeRef: (id: number) => JsRefLike;
  pos: number;

  constructor(buf: Uint8Array, start: number, end: number, makeRef: (id: number) => JsRefLike) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.pos = start;
    this.end = end;
    this.makeRef = makeRef;
  }

  private need(n: number): void {
    if (this.pos + n > this.end) throw new Error('truncated value from engine');
  }

  u8(): number {
    this.need(1);
    return this.buf[this.pos++]!;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  string(): string {
    const n = this.u32();
    this.need(n);
    const s = decoder.decode(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }

  value(): JsValue {
    const tag = this.u8();
    switch (tag) {
      case Tag.undefined:
        return undefined;
      case Tag.null:
        return null;
      case Tag.false:
        return false;
      case Tag.true:
        return true;
      case Tag.number: {
        this.need(8);
        const v = this.view.getFloat64(this.pos, true);
        this.pos += 8;
        return v;
      }
      case Tag.string:
        return this.string();
      case Tag.array: {
        const n = this.u32();
        const out: JsValue[] = [];
        for (let i = 0; i < n; i++) out.push(this.value());
        return out;
      }
      case Tag.object: {
        const n = this.u32();
        const out: { [key: string]: JsValue } = {};
        for (let i = 0; i < n; i++) {
          const key = this.string();
          out[key] = this.value();
        }
        return out;
      }
      case Tag.ref:
        return this.makeRef(this.u32());
      case Tag.bytes: {
        const n = this.u32();
        this.need(n);
        const out = this.buf.slice(this.pos, this.pos + n); // a copy: wasm memory can move
        this.pos += n;
        return out;
      }
      default:
        throw new Error(`unknown value tag ${tag} from engine`);
    }
  }
}
