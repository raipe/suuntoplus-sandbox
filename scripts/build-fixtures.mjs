// Builds the test apps in test/apps/* into packages in test/fixtures/ (.fea, or .dev for device apps),
// with the build library of the SuuntoPlus Editor VS Code extension (found in ~/.vscode/extensions, or
// set SUUNTOPLUS_BUILD to its bin/build-app.js). The packages are committed, so tests need no Editor.
//
//   node scripts/build-fixtures.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APPS = join(ROOT, 'test', 'apps');
const OUT = join(ROOT, 'test', 'fixtures');
const DISPLAY = 'q';

function findBuildTool() {
  if (process.env.SUUNTOPLUS_BUILD) return process.env.SUUNTOPLUS_BUILD;
  const ext = join(homedir(), '.vscode', 'extensions');
  const editors = existsSync(ext)
    ? readdirSync(ext)
        .filter((d) => d.startsWith('suunto.suuntoplus-editor-'))
        .sort()
    : [];
  const latest = editors.at(-1);
  if (!latest) throw new Error('SuuntoPlus Editor extension not found; set SUUNTOPLUS_BUILD');
  return join(ext, latest, 'node_modules', '@suunto-internal', 'suuntoplus-tools', 'bin', 'build-app.js');
}

const tool = findBuildTool();
console.log(`build tool: ${tool}`);
for (const name of readdirSync(APPS)) {
  const appId = ('sbx' + name).slice(0, 8).padEnd(8, '0');
  const work = mkdtempSync(join(tmpdir(), 'sbx-fixture-'));
  try {
    const args = [tool, '--appID', appId, '--input', join(APPS, name), '--output', work, '--displayID', DISPLAY];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
    if (r.status !== 0) {
      process.stderr.write(r.stdout + r.stderr);
      throw new Error(`build of ${name} failed`);
    }
    const ext = existsSync(join(work, `${appId}-${DISPLAY}.dev`)) ? 'dev' : 'fea';
    copyFileSync(join(work, `${appId}-${DISPLAY}.${ext}`), join(OUT, `${name}.${ext}`));
    console.log(`built test/fixtures/${name}.${ext} (${appId})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
