#!/usr/bin/env node
// suuntoplus-sandbox command line: runs a .fea or .dev through the default scenario and reports memory.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { JsValue } from './engine/engine.ts';
import { App, type Checkpoint, type MemoryReport } from './runtime/app.ts';
import { KIND_LABELS, type Breakdown, type BreakdownKind } from './runtime/breakdown.ts';
import { findDisplay } from './runtime/displays.ts';
import { budgetVerdict, VERTICAL_BUDGET, watchUse, type BudgetVerdict, type WatchBudget } from './runtime/budget.ts';
import { runDefaultScenario, runDefaultScenarioRealtime, type ScenarioResult } from './runtime/scenario.ts';
import { readFea, type FeaPackage } from './runtime/fea.ts';
import type { Peripheral } from './runtime/ble.ts';
import { formatTrace, parseTrace, RecordingPeripheral, ReplayPeripheral } from './runtime/ble-trace.ts';
import { findUuidCandidates, serviceUuid, WebBluetoothPeripheral } from './runtime/ble-web.ts';
import { ANY_DEVICE, loadNodeBluetooth } from './node-bluetooth.ts';
import { exerciseResources } from './runtime/resources.ts';

const USAGE = `Usage: suuntoplus-sandbox <package> [options]

Runs a built SuuntoPlus app (.fea, or .dev for device apps) in the watch's JavaScript engine and
reports its memory: onLoad, a few seconds in the start menu (evaluate, timers, subscriptions),
onExerciseStart, getUserInterface and the scripts of its template, N seconds (evaluate, timers,
subscriptions), onExerciseEnd, getSummaryOutputs.

Options:
  --ticks <n>            seconds of exercise (evaluate calls), default 60
  --menu-ticks <n>       seconds in the start menu before the exercise starts (evaluate calls), default 10
  --variant <name>       engine build: lowmem (default, closest to the watch) or default
  --display <id>         watch display to simulate: s, m, l, n, o or q (default)
  --memory-limit <bytes> fail allocations above this many app bytes (exit code 1 if any fail)
  --block-limit <bytes>  fail single allocations larger than this (exit code 1 if any fail); default 4096
                         (the watch's) for lowmem, none for default; 0 for none
  --input <name=value>   input value (JSON, or else a string); repeatable
  --resource <path=value> resource value, e.g. /Activity/Current/Speed=3.2 (JSON, or else a string); repeatable
  --exercise-resources   values for common resources (a steady run: heart rate, speed, distance...);
                         --resource values replace them
  --storage <key=value>  localStorage value over data.jsn (JSON, or else a string); repeatable
  --breakdown            show what the memory consists of (by kind, by source, largest items)
  --no-gc-after-callbacks  leave garbage to the engine's own GC, as the watch might (higher peaks); without
                         this, a full GC runs after every callback
  --ble-device <name|id> run against a real BLE device ("any": the first that matches the app's search),
                         in real time: --ticks are seconds; Ctrl+C ends early (needs: npm install webbluetooth)
  --ble-service <uuid>   declare a service the app registers (repeatable); UUIDs found in the app are declared too
  --record <file>        with --ble-device: write the BLE session to a trace file
  --ble-replay <file>    replay a recorded BLE trace instead of the simulated device
  --json <file>          also write the full report as JSON ("-" for stdout only)
  -h, --help             show this help

Exit code: 0 ok, 1 callback errors or failed allocations, 2 the app could not be loaded.`;

function parseValue(text: string): JsValue {
  try {
    return JSON.parse(text) as JsValue;
  } catch {
    return text;
  }
}

function pairs(list: string[] | undefined, what: string): Record<string, JsValue> {
  const out: Record<string, JsValue> = {};
  for (const item of list ?? []) {
    const eq = item.indexOf('=');
    if (eq <= 0) throw new Error(`--${what} needs name=value, got "${item}"`);
    out[item.slice(0, eq)] = parseValue(item.slice(eq + 1));
  }
  return out;
}

const n = (v: number) => Math.round(v).toLocaleString('en-US');

type WithBreakdown = Checkpoint & { breakdown: Breakdown };

/** The memory limit's outcome: not exceeded, refusals that GCs recovered from, or failed requests. */
function memoryLimitSummary({ refused, failed }: MemoryReport): string {
  if (!refused) return 'not exceeded';
  const attempts = `${n(refused)} attempts refused`;
  if (!failed) return `no request failed; ${attempts}, each recovered after a GC`;
  return `${n(failed)} ${failed === 1 ? 'request' : 'requests'} failed (${attempts})`;
}

interface BudgetReport extends WatchBudget {
  /** The highest watch use of a checkpoint's peak in the run. */
  highest: number;
  /** That checkpoint's peak and its blocks and strings then, above the baseline. */
  peak: number;
  peakBlocks: number;
  peakStrings: number;
  verdict: BudgetVerdict;
}

/** The run's highest watch use against a watch's budget. */
function budgetReport(memory: MemoryReport, budget: WatchBudget): BudgetReport {
  const use = (c: Checkpoint) => watchUse(c.peak, c.peakBlocks, c.peakStrings, budget);
  const top = memory.checkpoints.reduce<Checkpoint | undefined>((a, c) => (a && use(a) >= use(c) ? a : c), undefined);
  const peak = top?.peak ?? 0;
  const peakBlocks = top?.peakBlocks ?? 0;
  const peakStrings = top?.peakStrings ?? 0;
  const verdict = budgetVerdict(peak, peakBlocks, peakStrings, budget);
  const highest = watchUse(peak, peakBlocks, peakStrings, budget);
  return { ...budget, highest, peak, peakBlocks, peakStrings, verdict };
}

function printBudget(b: BudgetReport): void {
  const verdict = { fits: 'fits', close: 'close to the limit', 'too big': 'too big' }[b.verdict];
  console.log(`
${b.watch}: ${verdict}`);
  console.log(
    `  watch use ${n(b.highest)} B: peak ${n(b.peak)} B in ${n(b.peakBlocks)} blocks, ${n(b.peakStrings)} of them ` +
      `strings; the watch spends ${b.stringBytes} B more per string, ${b.blockBytes} B per other block`,
  );
  const overlap = b.unloaded <= b.held ? " (the firmware's own use varies)" : '';
  console.log(
    `  apps held up to ${n(b.held)} B there through an exercise; ` +
      `the least that failed was ${n(b.unloaded)} B${overlap}`,
  );
  if (b.verdict === 'fits') return;
  const limit = b.held - (b.highest - b.peak);
  console.log('  The watch unloads an app that holds too much, without telling the user. The peak includes');
  console.log(`  garbage a GC could free: --memory-limit ${limit} shows whether the app runs in what was held.`);
}

/** What memory consists of after load, with the view open and at the last tick. */
function printBreakdown(checkpoints: Checkpoint[]): void {
  const lastTick = checkpoints.filter((c) => c.label.startsWith('tick ')).at(-1);
  const at = (label: string) => checkpoints.find((c) => c.label === label);
  const shown = [at('loaded'), at('view'), lastTick].filter((c): c is WithBreakdown => c?.breakdown !== undefined);
  const last = shown.at(-1);
  if (!last) return;
  const kinds = new Set(shown.flatMap((c) => Object.keys(c.breakdown.kinds) as BreakdownKind[]));
  const bytes = (c: WithBreakdown, k: BreakdownKind) => c.breakdown.kinds[k]?.bytes ?? 0;
  const rows = [...kinds].sort((a, b) => bytes(last, b) - bytes(last, a));
  console.log('\nWhat the app holds (bytes above the baseline, after GC)');
  console.log(
    table([
      ['kind', ...shown.map((c) => c.label)],
      ...rows.map((k) => [KIND_LABELS[k], ...shown.map((c) => n(bytes(c, k)))]),
      ['total', ...shown.map((c) => n(c.breakdown.total))],
    ]),
  );
  const sources = last.breakdown.bySource.map((s) => `${s.source} ${n(s.bytes)}`).join(', ');
  if (sources) console.log(`Functions by source (${last.label}): ${sources}`);
  if (!last.breakdown.largest.length) return;
  console.log(`Largest items (${last.label}):`);
  const kindWidth = Math.max(...last.breakdown.largest.map((i) => KIND_LABELS[i.kind].length));
  const sizeWidth = Math.max(...last.breakdown.largest.map((i) => n(i.bytes).length));
  for (const i of last.breakdown.largest) {
    const kind = KIND_LABELS[i.kind].padEnd(kindWidth);
    console.log(`  ${kind}   ${n(i.bytes).padStart(sizeWidth)}   ${i.grown ? '(grew) ' : ''}${i.description}`);
  }
}
const table = (rows: string[][]): string => {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  const pad = (cell: string, c: number) => (c === 0 ? cell.padEnd(widths[c]!) : cell.padStart(widths[c]!));
  return rows.map((r) => '  ' + r.map(pad).join('   ')).join('\n');
};

/** Set when a real BLE device was used: its native handles can keep Node running. */
let realDevice = false;

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        ticks: { type: 'string' },
        'menu-ticks': { type: 'string' },
        variant: { type: 'string' },
        display: { type: 'string' },
        'memory-limit': { type: 'string' },
        'block-limit': { type: 'string' },
        input: { type: 'string', multiple: true },
        resource: { type: 'string', multiple: true },
        'exercise-resources': { type: 'boolean' },
        storage: { type: 'string', multiple: true },
        json: { type: 'string' },
        breakdown: { type: 'boolean' },
        'no-gc-after-callbacks': { type: 'boolean' },
        'ble-device': { type: 'string' },
        'ble-service': { type: 'string', multiple: true },
        record: { type: 'string' },
        'ble-replay': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: o, positionals } = args;
  if (o.help || positionals.length !== 1) {
    (o.help ? console.log : console.error)(USAGE);
    return o.help ? 0 : 2;
  }
  const variant = o.variant ?? 'lowmem';
  if (variant !== 'lowmem' && variant !== 'default') {
    console.error(`unknown --variant "${variant}"`);
    return 2;
  }
  if (o.display !== undefined) {
    try {
      findDisplay(o.display);
    } catch (e) {
      console.error(`--display: ${(e as Error).message}`);
      return 2;
    }
  }
  const ticks = o.ticks === undefined ? 60 : Number(o.ticks);
  const memoryLimit = o['memory-limit'] === undefined ? undefined : Number(o['memory-limit']);
  if (!Number.isInteger(ticks) || ticks < 1 || (memoryLimit !== undefined && !(memoryLimit > 0))) {
    console.error('--ticks and --memory-limit need positive numbers');
    return 2;
  }
  const menuTicks = o['menu-ticks'] === undefined ? 10 : Number(o['menu-ticks']);
  if (!Number.isInteger(menuTicks) || menuTicks < 0) {
    console.error('--menu-ticks needs a whole number (0 for none)');
    return 2;
  }
  const blockLimit = o['block-limit'] === undefined ? undefined : Number(o['block-limit']);
  if (blockLimit !== undefined && !(Number.isInteger(blockLimit) && blockLimit >= 0)) {
    console.error('--block-limit needs a whole number of bytes (0 for none)');
    return 2;
  }

  const device = o['ble-device'];
  if (device !== undefined && o['ble-replay'] !== undefined) {
    console.error('use either --ble-device or --ble-replay');
    return 2;
  }
  if (o.record !== undefined && device === undefined) {
    console.error('--record needs --ble-device');
    return 2;
  }

  const file = positionals[0]!;
  let pkg: FeaPackage;
  try {
    pkg = await readFea(new Uint8Array(readFileSync(file)));
  } catch (e) {
    console.error(`cannot load ${file}: ${(e as Error).message}`);
    return 2;
  }

  let peripheral: Peripheral | undefined;
  let web: WebBluetoothPeripheral | undefined;
  let recording: RecordingPeripheral | undefined;
  if (o['ble-replay'] !== undefined) {
    try {
      peripheral = new ReplayPeripheral(parseTrace(readFileSync(o['ble-replay'], 'utf8')));
    } catch (e) {
      console.error(`cannot read trace ${o['ble-replay']}: ${(e as Error).message}`);
      return 2;
    }
  } else if (device !== undefined) {
    const declared: string[] = [];
    for (const s of o['ble-service'] ?? []) {
      const uuid = serviceUuid(s);
      if (!uuid) {
        console.error(`--ble-service "${s}" is not a UUID (give 4 or 8 hex digits, or a full UUID)`);
        return 2;
      }
      declared.push(uuid);
    }
    const services = [...new Set([...declared, ...findUuidCandidates(pkg)])];
    try {
      web = new WebBluetoothPeripheral(await loadNodeBluetooth(device), {
        services,
        onDevice: (d) => console.error(`BLE: device ${d.name ?? '(no name)'} (${d.id})`),
      });
      realDevice = true;
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
    const target = device === ANY_DEVICE ? 'the first matching device' : device;
    console.error(`BLE: looking for ${target}; services declared: ${services.join(', ') || '(none)'}`);
    peripheral = web;
    if (o.record !== undefined) peripheral = recording = new RecordingPeripheral(web, { app: pkg.manifest.name });
  }

  let app: App;
  try {
    app = await App.load(pkg, {
      peripheral,
      variant,
      display: o.display,
      memoryLimit,
      blockLimit,
      inputs: pairs(o.input, 'input'),
      resources: { ...(o['exercise-resources'] ? exerciseResources() : {}), ...pairs(o.resource, 'resource') },
      storage: pairs(o.storage, 'storage'),
      breakdown: o.breakdown ?? false,
      gcAfterScripts: !o['no-gc-after-callbacks'],
    });
  } catch (e) {
    console.error(`cannot load ${file}: ${(e as Error).message}`);
    return 2;
  }

  let result: ScenarioResult;
  if (web) {
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.once('SIGINT', stop);
    result = await runDefaultScenarioRealtime(app, { ticks, menuTicks, signal: abort.signal });
    process.off('SIGINT', stop);
    const d = web.device;
    if (!d) console.error('BLE: no device found');
    if (recording && o.record !== undefined) {
      if (d) recording.device = d;
      writeFileSync(o.record, formatTrace(recording.trace()));
      console.error(`BLE: trace written to ${o.record}`);
    }
  } else {
    result = runDefaultScenario(app, { ticks, menuTicks });
  }
  const memory = app.memory();
  const layout = app.engine.layout();
  const outputs = app.outputs();
  const missingResources = app.missingResources();
  const budget = variant === 'lowmem' && memoryLimit === undefined ? budgetReport(memory, VERTICAL_BUDGET) : undefined;
  const report = {
    file,
    manifest: app.manifest,
    callbacks: app.callbacks,
    layout,
    memory,
    result,
    outputs,
    missingResources,
    budget,
    log: app.log,
  };

  if (o.json === '-') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const m = app.manifest;
    console.log(`${m.name}${m.version ? ' ' + m.version : ''}  (${file})`);
    console.log(`main.js ${n(memory.mainJsBytes)} B minified; callbacks: ${app.callbacks.join(', ')}`);
    const v = layout.duktape;
    console.log(
      `engine: ${variant}, Duktape ${Math.floor(v / 10000)}.${Math.floor(v / 100) % 100}.${v % 100}, ` +
        `${layout.ptr * 8}-bit; baseline ${n(memory.baseline)} B (engine and natives; not counted below)`,
    );
    console.log('\nMemory above the baseline (bytes)');
    console.log(
      table([
        [
          'checkpoint',
          'live after GC',
          'blocks',
          'peak since previous',
          'largest block',
          'engine block',
          'allocations',
        ],
        ...memory.checkpoints.map((c) => [
          c.label,
          n(c.live),
          n(c.blocks),
          n(c.peak),
          n(c.largestRequest),
          n(c.largestEngineRequest),
          n(c.allocations),
        ]),
      ]),
    );
    console.log('\nCallbacks');
    console.log(
      table([
        ['callback', 'calls', 'errors', 'peak', 'largest block', 'engine block', 'allocations/call'],
        ...Object.entries(memory.callbacks).map(([name, s]) => [
          name,
          n(s.calls),
          n(s.errors),
          n(s.maxPeak),
          n(s.maxLargestRequest),
          n(s.maxLargestEngineRequest),
          n(s.maxAllocations),
        ]),
      ]),
    );
    if (o.breakdown) printBreakdown(memory.checkpoints);
    const g = result.growthPerTick;
    const growth = `${g > 0 ? '+' : ''}${g.toFixed(1)} B per tick`;
    const window = `live after GC, ticks ${Math.ceil(ticks / 2)}-${ticks}`;
    console.log(`\nGrowth: ${growth} (${window})${g > 0 ? '  <- possible leak' : ''}`);
    if (memoryLimit !== undefined) {
      console.log(`Memory limit ${n(memoryLimit)} B: ${memoryLimitSummary(memory)}`);
    }
    if (memory.blockLimit > 0) {
      const oversize = memory.oversize
        ? `${memory.oversize} allocation attempts refused, largest request ${n(memory.largestOversize)} B`
        : 'not exceeded';
      console.log(`Block limit ${n(memory.blockLimit)} B: ${oversize}`);
    }
    if (budget) printBudget(budget);
    const outputList = Object.entries(outputs).map(([k, val]) => `${k}=${JSON.stringify(val)}`);
    console.log(`\nOutputs: ${outputList.join(', ') || '(none)'}`);
    const viewNote = result.view ? ` (view scripts of ${result.view} run; not rendered)` : '';
    console.log(`getUserInterface: ${JSON.stringify(result.userInterface)}${viewNote}`);
    if (result.summary !== undefined) console.log(`getSummaryOutputs: ${JSON.stringify(result.summary)}`);

    const unimplemented = new Map<string, number>();
    const approximated = new Map<string, number>();
    const display = new Map<string, number>();
    const lines = new Map<string, number>(); // repeated lines are shown once, with a count
    for (const e of app.log) {
      if (e.kind === 'unimplemented' || e.kind === 'approximated' || e.kind === 'ui') {
        const counts = e.kind === 'unimplemented' ? unimplemented : e.kind === 'ui' ? display : approximated;
        const fn = e.text.slice(0, e.text.indexOf('('));
        counts.set(fn, (counts.get(fn) ?? 0) + 1);
      } else if (e.kind === 'resource' && e.text.startsWith('no value for ')) {
        // summarized below
      } else {
        const line = `  ${e.kind}${e.callback ? ` in ${e.callback}` : ''}: ${e.text}`;
        lines.set(line, (lines.get(line) ?? 0) + 1);
      }
    }
    if (lines.size) {
      const shown = [...lines].map(([line, c]) => (c > 1 ? `${line}  (x${c})` : line));
      console.log(`\nLog (${shown.length} distinct):`);
      const more = shown.length > 20 ? `\n  ... ${shown.length - 20} more (see --json)` : '';
      console.log(shown.slice(0, 20).join('\n') + more);
    }
    if (missingResources.length) {
      console.log(`\nResources without a value (set them with --resource): ${missingResources.join(', ')}`);
    }
    if (approximated.size) {
      console.log(
        '\nApproximated (translate returns its text, formatValue the plain value): ' +
          [...approximated].map(([fn, c]) => `${fn} x${c}`).join(', '),
      );
    }
    if (display.size) {
      console.log(`
Display calls (recorded, not drawn): ${[...display].map(([fn, c]) => `${fn} x${c}`).join(', ')}`);
    }
    if (unimplemented.size) {
      console.log(
        '\nNot simulated yet (called, returned undefined): ' +
          [...unimplemented].map(([fn, c]) => `${fn} x${c}`).join(', '),
      );
    }
    if (o.json) writeFileSync(o.json, JSON.stringify(report, null, 2) + '\n');
  }

  app.dispose();
  return result.errors > 0 || memory.failed > 0 ? 1 : 0;
}

process.exitCode = await main();
// A real BLE device's native handles can keep Node running: exit once stdout and stderr are written.
if (realDevice) process.stdout.write('', () => process.stderr.write('', () => process.exit()));
