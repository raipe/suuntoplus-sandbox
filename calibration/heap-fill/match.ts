// Finds the smallest sandbox memory limit (bytes above the baseline, lowmem, as --memory-limit) at which
// the heap-fill probe holds the blocks the watch held, and the probe's own fill at that limit.
//
//   node calibration/heap-fill/match.ts <heap-fill.fea> <n4096> <n1024>
//
// The counts are from a watch's log lines 'p <when> 4096 <n>' and 'p <when> 1024 <n>'. The probe holds
// the same memory in every callback, so the sandbox replays them in onExerciseStart whatever <when> was.
import { readFile } from 'node:fs/promises';
import { App, readFea, runDefaultScenario } from '../../src/index.ts';

const HIGHEST = 250_000;

const [fea = '', n4096 = '', n1024 = ''] = process.argv.slice(2);
if (!fea || !/^\d+$/.test(n4096) || !/^\d+$/.test(n1024)) {
  console.error('usage: node match.ts <heap-fill.fea> <n4096> <n1024>');
  process.exit(2);
}
const pkg = await readFea(new Uint8Array(await readFile(fea)));

/** The probe's log lines in onExerciseStart, run with the given limit and localStorage. */
async function probeLines(memoryLimit: number, storage: Record<string, string>): Promise<string[]> {
  const app = await App.load(pkg, { memoryLimit, storage });
  try {
    runDefaultScenario(app, { ticks: 1 });
    return app.log
      .filter((e) => e.kind === 'systemEvent' && e.text.startsWith('p s '))
      .map((e) => e.text.slice(2));
  } finally {
    app.dispose();
  }
}

async function holds(memoryLimit: number): Promise<boolean> {
  const lines = await probeLines(memoryLimit, { replay: `${n4096},${n1024}` });
  return lines.includes('s replay ok');
}

if (!(await holds(HIGHEST))) {
  console.error(`the sandbox cannot hold these blocks even with a limit of ${HIGHEST} B`);
  process.exit(1);
}
let low = 0;
let high = HIGHEST;
while (high - low > 4) {
  const mid = Math.floor((low + high) / 8) * 4;
  if (await holds(mid)) high = mid;
  else low = mid;
}
console.log(`watch: ${n4096} x 4096 B, ${n1024} x 1024 B`);
console.log(`smallest limit that holds them: ${high} B`);
for (const line of await probeLines(high, {})) console.log(`sandbox fill at that limit: ${line}`);
