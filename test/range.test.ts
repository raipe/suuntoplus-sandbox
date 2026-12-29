import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, templateRanges, type AppOptions } from '../src/index.ts';
import { pkg } from './helpers.ts';

const range = (input: string, ubound: string) =>
  `<range><id>r</id><ubound>${ubound}</ubound><input>${input}</input>` +
  '<arcStart>0.622</arcStart><arcStop>0.878</arcStop><style><width><pixel>448</pixel></width></style></range>';

async function open(input: string, ubound: string, resources: AppOptions['resources'] = {}): Promise<App> {
  const app = await App.load(pkg([], '', {}, { 't.xml': `<uiView>${range(input, ubound)}</uiView>` }), { resources });
  app.openView('t');
  return app;
}

const fraction = async (value: number, bound: number) =>
  (await open('/Steps', '/Target', { '/Steps': value, '/Target': bound })).ui.ranges[0]!.fraction;

describe('range elements', () => {
  it('are read from the template in document order', () => {
    const xml = `<uiView>${range('/Steps', '/Target')}<div><range><input>/N</input></range></div></uiView>`;
    assert.deepEqual(templateRanges(xml), [
      { id: 'r', input: '/Steps', ubound: '/Target', arcStart: 0.622, arcStop: 0.878 },
      { input: '/N', arcStart: 0, arcStop: 1 },
    ]);
  });

  it('are filled by the share of the input in the upper bound', async () => {
    const app = await open('/Steps', '/Target', { '/Steps': 2500, '/Target': 10000 });
    assert.deepEqual(app.ui.ranges, [{ id: 'r', arcStart: 0.622, arcStop: 0.878, fraction: 0.25 }]);
  });

  it('follow the input and the upper bound at each tick', async () => {
    const app = await open('/Steps', '/Target', { '/Steps': 2500, '/Target': 10000 });
    app.resources.set('/Steps', 5000);
    app.tick();
    assert.equal(app.ui.ranges[0]!.fraction, 0.5);
    app.resources.set('/Target', 20000);
    app.tick();
    assert.equal(app.ui.ranges[0]!.fraction, 0.25);
  });

  it('take a number as the upper bound', async () => {
    const app = await open('/Balance', '100', { '/Balance': 72 });
    assert.equal(app.ui.ranges[0]!.fraction, 0.72);
    const endless = await open('/Balance', 'Infinity', { '/Balance': 72 });
    assert.equal(endless.ui.ranges[0]!.fraction, 0);
    assert.deepEqual(endless.missingResources(), []);
  });

  it('are full above the upper bound and empty below 0', async () => {
    assert.equal(await fraction(12000, 10000), 1);
    assert.equal(await fraction(-5, 10000), 0);
  });

  it('have no fraction without a value or a positive upper bound', async () => {
    assert.equal(await fraction(100, 0), undefined);
    assert.equal((await open('/Steps', '/Target', { '/Target': 10 })).ui.ranges[0]!.fraction, undefined);
    assert.equal((await open('/Steps', '/Target', { '/Steps': 10 })).ui.ranges[0]!.fraction, undefined);
  });

  it('say that a script input is not simulated, once', async () => {
    const app = await open('(spo2Val)', '100');
    app.tick(2);
    assert.equal(app.ui.ranges[0]!.unsupported, 'script input');
    assert.deepEqual(
      app.log.filter((e) => e.kind === 'unimplemented').map((e) => e.text),
      ['range script input'],
    );
  });

  it('are gone when the view closes', async () => {
    const app = await open('/Steps', '100', { '/Steps': 1 });
    app.closeView();
    assert.deepEqual(app.ui.ranges, []);
  });
});
