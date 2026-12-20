// Finds the smallest sandbox memory limit (bytes above the baseline, lowmem, as --memory-limit) at which
// a heap-hold probe holds its blocks through a 60-second default scenario without a failed request.
//
//   node calibration/heap-hold/match.ts <heap-hold.fea>
//
// Give it the package that ran on the watch: the amount held is built into it.
import { readFile } from 'node:fs/promises';
import { App, readFea, runDefaultScenario } from '../../src/index.ts';

const HIGHEST = 250_000;
const TICKS = 60;

const [fea = ''] = process.argv.slice(2);
if (!fea) {
  console.error('usage: node match.ts <heap-hold.fea>');
  process.exit(2);
}
const pkg = await readFea(new Uint8Array(await readFile(fea)));

/** The hold line the probe logged, if it held its blocks without a failed request; else undefined. */
async function holdLine(memoryLimit: number): Promise<string | undefined> {
  const app = await App.load(pkg, { memoryLimit });
  try {
    runDefaultScenario(app, { ticks: TICKS });
    const line = app.log.find((e) => e.kind === 'systemEvent' && e.text.startsWith('p hold '))?.text;
    return line?.endsWith(' ok') && app.memory().failed === 0 ? line.slice(2) : undefined;
  } finally {
    app.dispose();
  }
}

const held = await holdLine(HIGHEST);
if (!held) {
  console.error(`the sandbox cannot hold the probe's blocks even with a limit of ${HIGHEST} B`);
  process.exit(1);
}
let low = 0;
let high = HIGHEST;
while (high - low > 4) {
  const mid = Math.floor((low + high) / 8) * 4;
  if (await holdLine(mid)) high = mid;
  else low = mid;
}
console.log(`probe: ${held}`);
console.log(`smallest limit that holds it: ${high} B`);
