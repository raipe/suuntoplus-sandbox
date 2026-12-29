// suuntoplus-sandbox public API.
export {
  Engine,
  JsError,
  JsRef,
  WATCH_BLOCK_LIMIT,
  type CallOptions,
  type EngineLayout,
  type EngineOptions,
  type EngineVariant,
  type EvaluateOptions,
  type HeapItem,
  type HeapItemKind,
  type HeapWalk,
  type HostFunction,
  type JsValue,
  type MemoryStats,
  type SourceKind,
} from './engine/engine.ts';
export {
  App,
  type AppOptions,
  type CallbackStats,
  type Checkpoint,
  type MemoryAmount,
  type MemoryReport,
  type MemoryUse,
} from './runtime/app.ts';
export {
  CALLBACKS,
  callbacksFromMask,
  readFea,
  type CallbackName,
  type FeaPackage,
  type Manifest,
  type ManifestInput,
  type ManifestOutput,
} from './runtime/fea.ts';
export { type LogEntry, type LogKind } from './runtime/natives.ts';
export {
  CANVAS_DRAW_OPS,
  CANVAS_PATH_OPS,
  UI_COMMANDS,
  UiState,
  type CanvasDrawing,
  type CanvasOp,
  type CanvasStyle,
  type FormattedValue,
  type UiCommand,
  type UiCommandKind,
} from './runtime/ui.ts';
export {
  BLE_EVENT,
  uuidText,
  type BleEvent,
  type BleRequest,
  type Peripheral,
  type PeripheralHost,
} from './runtime/ble.ts';
export { SimulatedPeripheral, type SimulatedCharacteristic } from './runtime/ble-simulated.ts';
export {
  formatTrace,
  parseTrace,
  RecordingPeripheral,
  ReplayPeripheral,
  type BleTrace,
  type RecordingOptions,
  type TraceEntry,
} from './runtime/ble-trace.ts';
export { budgetVerdict, VERTICAL_BUDGET, watchUse, type BudgetVerdict, type WatchBudget } from './runtime/budget.ts';
export { DISPLAYS, findDisplay, type Display, type DisplayId } from './runtime/displays.ts';
export { AppStorage } from './runtime/storage.ts';
export { readZip } from './runtime/zip.ts';
export {
  runDefaultScenario,
  runDefaultScenarioRealtime,
  type RealtimeScenarioOptions,
  type ScenarioOptions,
  type ScenarioResult,
} from './runtime/scenario.ts';
export {
  findUuidCandidates,
  searchFilter,
  serviceUuid,
  WebBluetoothPeripheral,
  type BluetoothDeviceLike,
  type BluetoothFilterLike,
  type BluetoothLike,
  type CharacteristicLike,
  type GattServerLike,
  type WebBluetoothOptions,
} from './runtime/ble-web.ts';
export { runRealtime, systemClock, type Clock, type RealtimeOptions } from './runtime/realtime.ts';
export {
  GRAPH_WINDOW,
  graphRange,
  gridLabels,
  type GraphData,
  type GraphRange,
  type GraphRangeOptions,
  type GridLabel,
} from './runtime/graph.ts';
export { rangeFraction, type RangeData } from './runtime/range.ts';
export {
  exerciseResources,
  normalizePath,
  Resources,
  watchResources,
  type ResourceValue,
} from './runtime/resources.ts';
export {
  arrowToFunction,
  parseXml,
  templateEvals,
  templateGraphs,
  templateRanges,
  templateScripts,
  type ScriptKind,
  type TemplateEval,
  type TemplateGraph,
  type TemplateRange,
  type TemplateScript,
  type XmlElement,
} from './runtime/template.ts';
export {
  convert,
  formatPattern,
  Formatter,
  type FormatRange,
  type FormatSpec,
  type Formatted,
  type NamedFormat,
  type UnitSystem,
} from './runtime/format.ts';
export {
  computeBreakdown,
  KIND_LABELS,
  type Breakdown,
  type BreakdownItem,
  type BreakdownKind,
} from './runtime/breakdown.ts';
