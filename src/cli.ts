#!/usr/bin/env node
// suuntoplus-sandbox command line: runs a .fea through the default scenario and reports memory.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { JsValue } from './engine/engine.ts';
import { App } from './runtime/app.ts';
import { runDefaultScenario } from './runtime/scenario.ts';

const USAGE = `Usage: suuntoplus-sandbox <package> [options]

Runs a built SuuntoPlus app (.fea, or .dev for device apps) in the watch's JavaScript engine and
reports its memory:
onLoad, onExerciseStart, getUserInterface, N x evaluate, onExerciseEnd, getSummaryOutputs.

Options:
  --ticks <n>            seconds of exercise (evaluate calls), default 60
  --variant <name>       engine build: lowmem (default, closest to the watch) or default
  --memory-limit <bytes> fail allocations above this many app bytes (exit code 1 if any fail)
  --input <name=value>   input value (JSON, or else a string); repeatable
  --resource <path=value> resource value, e.g. /Activity/Current/Speed=3.2 (JSON, or else a string); repeatable
  --storage <key=value>  localStorage value over data.jsn (JSON, or else a string); repeatable
  --json <file>          also write the full report as JSON ("-" for stdout only)
  -h, --help             show this help

Exit code: 0 ok, 1 callback errors or refused allocations, 2 the app could not be loaded.`;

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
const table = (rows: string[][]): string => {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  return rows.map((r) => '  ' + r.map((cell, c) => (c === 0 ? cell.padEnd(widths[c]!) : cell.padStart(widths[c]!))).join('   ')).join('\n');
};

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        ticks: { type: 'string' },
        variant: { type: 'string' },
        'memory-limit': { type: 'string' },
        input: { type: 'string', multiple: true },
        resource: { type: 'string', multiple: true },
        storage: { type: 'string', multiple: true },
        json: { type: 'string' },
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
  const ticks = o.ticks === undefined ? 60 : Number(o.ticks);
  const memoryLimit = o['memory-limit'] === undefined ? undefined : Number(o['memory-limit']);
  if (!Number.isInteger(ticks) || ticks < 1 || (memoryLimit !== undefined && !(memoryLimit > 0))) {
    console.error('--ticks and --memory-limit need positive numbers');
    return 2;
  }

  const file = positionals[0]!;
  let app: App;
  try {
    app = await App.load(file, {
      variant,
      memoryLimit,
      inputs: pairs(o.input, 'input'),
      resources: pairs(o.resource, 'resource'),
      storage: pairs(o.storage, 'storage'),
    });
  } catch (e) {
    console.error(`cannot load ${file}: ${(e as Error).message}`);
    return 2;
  }

  const result = runDefaultScenario(app, { ticks });
  const memory = app.memory();
  const layout = app.engine.layout();
  const outputs = app.outputs();
  const missingResources = app.missingResources();
  const report = { file, manifest: app.manifest, callbacks: app.callbacks, layout, memory, result, outputs, missingResources, log: app.log };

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
        ['checkpoint', 'live after GC', 'peak since previous', 'largest block', 'allocations'],
        ...memory.checkpoints.map((c) => [c.label, n(c.live), n(c.peak), n(c.largestRequest), n(c.allocations)]),
      ]),
    );
    console.log('\nCallbacks');
    console.log(
      table([
        ['callback', 'calls', 'errors', 'peak', 'largest block', 'allocations/call'],
        ...Object.entries(memory.callbacks).map(([name, s]) => [
          name,
          n(s.calls),
          n(s.errors),
          n(s.maxPeak),
          n(s.maxLargestRequest),
          n(s.maxAllocations),
        ]),
      ]),
    );
    const g = result.growthPerTick;
    console.log(`\nGrowth: ${g > 0 ? '+' : ''}${g.toFixed(1)} B per tick (live after GC, ticks ${Math.ceil(ticks / 2)}-${ticks})${g > 0 ? '  <- possible leak' : ''}`);
    if (memoryLimit !== undefined) console.log(`Memory limit ${n(memoryLimit)} B: ${memory.refused ? `${memory.refused} allocations refused` : 'not exceeded'}`);
    console.log(`\nOutputs: ${Object.entries(outputs).map(([k, val]) => `${k}=${JSON.stringify(val)}`).join(', ') || '(none)'}`);
    console.log(
      `getUserInterface: ${JSON.stringify(result.userInterface)}${result.view ? ` (view scripts of ${result.view} run; not rendered)` : ''}`,
    );
    if (result.summary !== undefined) console.log(`getSummaryOutputs: ${JSON.stringify(result.summary)}`);

    const unimplemented = new Map<string, number>();
    const approximated = new Map<string, number>();
    const lines = new Map<string, number>(); // repeated lines are shown once, with a count
    for (const e of app.log) {
      if (e.kind === 'unimplemented' || e.kind === 'approximated') {
        const counts = e.kind === 'unimplemented' ? unimplemented : approximated;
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
      console.log(shown.slice(0, 20).join('\n') + (shown.length > 20 ? `\n  ... ${shown.length - 20} more (see --json)` : ''));
    }
    if (missingResources.length) {
      console.log(`\nResources without a value (set them with --resource): ${missingResources.join(', ')}`);
    }
    if (approximated.size) {
      console.log(
        `\nApproximated (translate returns its text, formatValue the plain value): ${[...approximated].map(([fn, c]) => `${fn} x${c}`).join(', ')}`,
      );
    }
    if (unimplemented.size) {
      console.log(
        `\nNot simulated yet (called, returned undefined): ${[...unimplemented].map(([fn, c]) => `${fn} x${c}`).join(', ')}`,
      );
    }
    if (o.json) writeFileSync(o.json, JSON.stringify(report, null, 2) + '\n');
  }

  app.dispose();
  return result.errors > 0 || memory.refused > 0 ? 1 : 0;
}

process.exitCode = await main();
