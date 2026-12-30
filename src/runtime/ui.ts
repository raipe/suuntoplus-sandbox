// What an app asks its display to show. Nothing is drawn; it is recorded:
//
//   formats    what each eval element shows, in document order (see format.ts)
//   texts      setText(target, text), latest per target
//   styles     setStyle(target, property, value) and setVis(target, visible), latest per target and property
//   rotations  gaugeControl(target, value, unit, id, ...), in degrees clockwise, latest per target
//   commands   navigate/next/previous/first/last/open/close/select calls, in order, until taken
//   canvases   the drawing calls of each canvas build function's latest run
//   graphs     each graph element's samples, range and grid labels (see graph.ts)
//   ranges     how much of its arc each range element fills (see range.ts)
//
// Targets are kept as the app passes them ("#id", "#feedback *", "uiViewSet"), without resolving them to
// elements. All of it is cleared when a view opens or closes.
import type { JsValue } from '../engine/engine.ts';
import type { GraphData } from './graph.ts';
import type { RangeData } from './range.ts';

export type UiCommandKind = 'navigate' | 'next' | 'previous' | 'first' | 'last' | 'open' | 'close' | 'select';

export const UI_COMMANDS: readonly UiCommandKind[] = [
  'navigate',
  'next',
  'previous',
  'first',
  'last',
  'open',
  'close',
  'select',
];

export interface UiCommand {
  kind: UiCommandKind;
  /** Selector of the element, such as "uiViewSet". */
  target: string;
  /** The other arguments, such as navigate's index, immediate and relative. */
  args: JsValue[];
}

/** Drawing state a drawing call used (set as properties on the context). */
export interface CanvasStyle {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  font: string;
  textAlign: string;
  textBaseline: string;
}

export interface CanvasOp {
  /** Context method, such as "arc" or "fillText". */
  op: string;
  args: JsValue[];
  /** For calls that draw (stroke, fill, fillText, fillRect, strokeRect, clearRect). */
  style?: CanvasStyle;
}

export interface CanvasDrawing {
  /** The canvas object's id, if it has one. */
  id?: string;
  /** Width and height the build function was given. */
  size: number;
  ops: CanvasOp[];
}

/** What an eval element shows. */
export interface FormattedValue {
  /** The eval's input path. */
  input?: string;
  /** Its outputFormat, if any. */
  format?: string;
  /** The input's value, or for an outputFormat script its result; undefined if there is none (or it failed). */
  value: JsValue;
  /** The text, if the format is one the sandbox formats (a named format from the spec, keyValue, time). */
  text?: string;
  /** The unit of `text`, for a <postfix> element. */
  unit?: string;
}

/** Canvas context methods that draw, and so record the drawing state. */
export const CANVAS_DRAW_OPS = ['stroke', 'fill', 'fillText', 'fillRect', 'strokeRect', 'clearRect'] as const;
/** Canvas context methods that change the path or the transform. */
export const CANVAS_PATH_OPS = [
  'beginPath',
  'closePath',
  'moveTo',
  'lineTo',
  'arc',
  'rect',
  'quadraticCurveTo',
  'bezierCurveTo',
  'save',
  'restore',
  'translate',
  'rotate',
  'scale',
] as const;

export class UiState {
  formats: FormattedValue[] = [];
  readonly texts = new Map<string, string>();
  readonly styles = new Map<string, Map<string, string>>();
  /** By target: the one of the call, or for an element in it "<target> #<id>". */
  readonly rotations = new Map<string, number>();
  /** By canvas build function, in document order. */
  canvases: CanvasDrawing[] = [];
  /** By graph element, in document order; replaced, never changed, when a graph changes. */
  graphs: GraphData[] = [];
  /** By range element, in document order; replaced, never changed, when a range changes. */
  ranges: RangeData[] = [];
  private commands: UiCommand[] = [];

  setText(target: string, text: string): void {
    this.texts.set(target, text);
  }

  setStyle(target: string, property: string, value: string): void {
    let props = this.styles.get(target);
    if (!props) this.styles.set(target, (props = new Map<string, string>()));
    props.set(property, value);
  }

  rotate(target: string, degrees: number): void {
    this.rotations.set(target, degrees);
  }

  command(kind: UiCommandKind, target: string, args: JsValue[]): void {
    this.commands.push({ kind, target, args });
  }

  /** The commands since the last call. */
  takeCommands(): UiCommand[] {
    const out = this.commands;
    this.commands = [];
    return out;
  }

  clear(): void {
    this.formats = [];
    this.texts.clear();
    this.styles.clear();
    this.rotations.clear();
    this.canvases = [];
    this.graphs = [];
    this.ranges = [];
    this.commands = [];
  }
}
