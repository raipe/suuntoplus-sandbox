// Compiled templates (*.xml in a .fea): the HTML templates after the build, where every attribute has
// become a child element (<div><id>x</id>...</div>). The sandbox does not render them; it finds the
// scripts in them, which run in the app's JS heap and so count toward its memory.
//
// Scripts:
//   onLoad, onActivate, onDeactivate   program code, run in the global scope (scripts share globals)
//   build (canvas objects)            `ctx => expr`, called with a drawing context
//   outputFormat "script x => expr"   called with the eval element's input value
//   onClick, onLongPressStart, ...    button handlers (in <userInput><pushButton>)
//   onTap                             program code, of any element

export interface XmlElement {
  name: string;
  children: XmlElement[];
  /** Text content directly inside the element. */
  text: string;
  /** The pieces of `text` and the child elements, in document order. */
  content: (string | XmlElement)[];
  parent?: XmlElement;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    }
    return ENTITIES[e] ?? m;
  });
}

/** Parses the build's XML: elements and text only (no attributes are used in it). */
export function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '#document', children: [], text: '', content: [] };
  let cur = root;
  const addText = (text: string) => {
    cur.text += text;
    const last = cur.content.length - 1;
    if (typeof cur.content[last] === 'string') cur.content[last] += text;
    else cur.content.push(text);
  };
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([^>\s]+)\s*>|<([^>\s/]+)[^>]*?(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) addText(m[1]);
    else if (m[2] !== undefined) {
      if (cur.name !== m[2] || !cur.parent) throw new Error(`template: unexpected </${m[2]}>`);
      cur = cur.parent;
    } else if (m[3] !== undefined) {
      const el: XmlElement = { name: m[3], children: [], text: '', content: [], parent: cur };
      cur.children.push(el);
      cur.content.push(el);
      if (m[4] !== '/') cur = el;
    } else if (m[5] !== undefined) addText(decode(m[5]));
  }
  if (cur !== root) throw new Error(`template: <${cur.name}> is not closed`);
  return root;
}

export type ScriptKind = 'onLoad' | 'onActivate' | 'onDeactivate' | 'build' | 'button' | 'tap';

export interface TemplateScript {
  kind: ScriptKind;
  /** Program code, or for build the arrow function's source. */
  source: string;
  /** Element the script belongs to, such as "uiView" or "object". */
  element: string;
  /** build: object type ("canvas"); button: "<button name> <event>". */
  detail?: string;
  /** build: the object's id, for control('#id', 'REFRESH'). */
  id?: string;
  /** tap: false if the element is in a uiView whose touchEnabled is false. */
  touchEnabled?: boolean;
}

const PROGRAM_EVENTS = new Set(['onLoad', 'onActivate', 'onDeactivate']);
const NOT_HANDLERS = new Set(['name', 'type', 'id', 'class', 'style']);

function childText(el: XmlElement, name: string): string | undefined {
  return el.children.find((c) => c.name === name)?.text.trim();
}

/** The scripts of a template, in document order. */
export function templateScripts(xml: string): TemplateScript[] {
  const out: TemplateScript[] = [];
  const walk = (el: XmlElement, touchEnabled: boolean) => {
    if (el.name === 'uiView' && childText(el, 'touchEnabled') === 'false') touchEnabled = false;
    for (const c of el.children) {
      const source = c.text.trim();
      if (PROGRAM_EVENTS.has(c.name) && c.children.length === 0 && source) {
        out.push({ kind: c.name as ScriptKind, source, element: el.name });
      } else if (c.name === 'onTap' && c.children.length === 0 && source) {
        out.push({ kind: 'tap', source, element: el.name, touchEnabled });
      } else if (c.name === 'build' && el.name === 'object' && source) {
        out.push({ kind: 'build', source, element: el.name, detail: childText(el, 'type'), id: childText(el, 'id') });
      } else if (el.name === 'pushButton' && /^on[A-Z]/.test(c.name) && !NOT_HANDLERS.has(c.name) && source) {
        out.push({ kind: 'button', source, element: el.name, detail: `${childText(el, 'name') ?? '?'} ${c.name}` });
      }
      walk(c, touchEnabled);
    }
  };
  walk(parseXml(xml), true);
  return out;
}

export interface TemplateEval {
  /** Input path. */
  input?: string;
  /** outputFormat: a named format, "script x => ...", "keyValue ...", ...; absent if none. */
  format?: string;
  /** For a "script x => ..." outputFormat: the arrow function's source. */
  script?: string;
}

/** Every eval element of a template, in document order. */
export function templateEvals(xml: string): TemplateEval[] {
  const out: TemplateEval[] = [];
  const walk = (el: XmlElement) => {
    for (const c of el.children) {
      if (c.name === 'eval') {
        const format = childText(c, 'outputFormat');
        const script = format?.startsWith('script ') ? format.slice(7).trim() : undefined;
        out.push({ input: childText(c, 'input'), format, ...(script !== undefined && { script }) });
      }
      walk(c);
    }
  };
  walk(parseXml(xml));
  return out;
}

export interface TemplateGraph {
  type?: string;
  input?: string;
  inputType: string;
  iterate?: string;
  grid: string;
  labels?: string;
  valueFormat?: string;
  /** Suggested Y minimum: min, otherwise minMetric. */
  min?: number;
  /** Suggested Y maximum: max, otherwise maxMetric. */
  max?: number;
  minType: string;
  maxType: string;
  slack: number;
  fillReference?: number;
  id?: string;
  /** Whether its style sets fill-color or fill. */
  fill: boolean;
  /** Whether its style sets stroke-color or stroke. */
  stroke: boolean;
  /** Number attributes that were present but not numbers, by name. */
  invalid: string[];
}

/** Every graph element of a template, in document order, with the defaults of absent attributes. */
export function templateGraphs(xml: string): TemplateGraph[] {
  const out: TemplateGraph[] = [];
  const walk = (el: XmlElement) => {
    for (const c of el.children) {
      if (c.name === 'graph') out.push(graphOf(c));
      walk(c);
    }
  };
  walk(parseXml(xml));
  return out;
}

export interface TemplateRange {
  id?: string;
  input?: string;
  /** Upper bound: a number or a resource path. */
  ubound?: string;
  /** Ends of the arc, in turns clockwise from 3 o'clock; 0 and 1 where they are absent or not numbers. */
  arcStart: number;
  arcStop: number;
}

/** Every range element of a template, in document order. */
export function templateRanges(xml: string): TemplateRange[] {
  const out: TemplateRange[] = [];
  const walk = (el: XmlElement) => {
    for (const c of el.children) {
      if (c.name === 'range') out.push(rangeOf(c));
      walk(c);
    }
  };
  walk(parseXml(xml));
  return out;
}

function rangeOf(el: XmlElement): TemplateRange {
  const number = (name: string, fallback: number): number => {
    const text = childText(el, name);
    return text && Number.isFinite(Number(text)) ? Number(text) : fallback;
  };
  const range: TemplateRange = { arcStart: number('arcStart', 0), arcStop: number('arcStop', 1) };
  for (const name of ['id', 'input', 'ubound'] as const) {
    const text = childText(el, name);
    if (text !== undefined) range[name] = text;
  }
  return range;
}

function styled(el: XmlElement, ...properties: string[]): boolean {
  const style = el.children.find((c) => c.name === 'style');
  return style?.children.some((c) => properties.includes(c.name)) ?? false;
}

function graphOf(el: XmlElement): TemplateGraph {
  const invalid: string[] = [];
  const number = (name: string): number | undefined => {
    const text = childText(el, name);
    if (text === undefined) return undefined;
    const n = Number(text);
    if (text === '' || !Number.isFinite(n)) {
      invalid.push(name);
      return undefined;
    }
    return n;
  };
  const graph: TemplateGraph = {
    inputType: childText(el, 'inputType') ?? 'subscribe',
    grid: childText(el, 'grid') ?? 'none',
    minType: childText(el, 'minType') ?? 'autoscale',
    maxType: childText(el, 'maxType') ?? 'autoscale',
    slack: number('slack') ?? 0,
    fill: styled(el, 'fill-color', 'fill'),
    stroke: styled(el, 'stroke-color', 'stroke'),
    invalid,
  };
  for (const name of ['type', 'input', 'iterate', 'labels', 'valueFormat', 'id'] as const) {
    const text = childText(el, name);
    if (text !== undefined) graph[name] = text;
  }
  const min = number('min') ?? number('minMetric');
  const max = number('max') ?? number('maxMetric');
  const fillReference = number('fillReference');
  if (min !== undefined) graph.min = min;
  if (max !== undefined) graph.max = max;
  if (fillReference !== undefined) graph.fillReference = fillReference;
  return graph;
}

/**
 * Turns a build or outputFormat script, `name => expression`, into an ES5 function expression.
 *
 * This is template syntax, not JavaScript: Duktape has no arrow functions, and the build leaves these
 * scripts as written, so the firmware must take them apart itself. Only the documented form is
 * accepted (one parameter, an expression body, which may end with ";"); anything else, such as `(a, b) => ...` or
 * `x => { ... }`, throws, since the watch may not accept it. Arrows inside the expression are left to
 * Duktape, which rejects them as the watch would.
 */
export function arrowToFunction(source: string): string {
  const m = /^\s*([A-Za-z_$][\w$]*)\s*=>\s*([\s\S]*?)\s*;?\s*$/.exec(source);
  if (!m || m[2] === '' || m[2]!.startsWith('{')) {
    throw new SyntaxError(`unsupported script syntax (expected "name => expression"): ${source.trim()}`);
  }
  return `(function(${m[1]}){return (${m[2]}\n);})`;
}
