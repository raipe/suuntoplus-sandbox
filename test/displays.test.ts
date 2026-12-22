import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from '../src/index.ts';
import { pkg, traces } from './helpers.ts';

const PROBE = 'return function(_e){if(2===_e)return typeof localStorage;' +
  "if(1===_e)return localStorage.getItem('k')}";
const withData = () => ({ ...pkg(['onLoad', 'evaluate'], PROBE), data: { k: 'v' } });

describe('displays', () => {
  for (const display of ['s', 'm', 'l']) {
    it(`has no localStorage on UI1 display ${display}`, async () => {
      const app = await App.load(withData(), { display });
      assert.equal(app.call('onLoad'), 'undefined');
      assert.throws(() => app.call('evaluate'), /ReferenceError/);
      assert.deepEqual(app.storage.keys(), []);
      app.dispose();
    });
  }

  for (const display of ['n', 'o', 'q', undefined]) {
    it(`has localStorage on UI2 display ${display ?? '(default)'}`, async () => {
      const app = await App.load(withData(), { display });
      assert.equal(app.call('onLoad'), 'object');
      assert.equal(app.call('evaluate'), 'v');
      app.dispose();
    });
  }

  it('has no localStorage in ext files and template scripts on UI1 either', async () => {
    const app = await App.load(
      pkg(['onLoad'], "return function(_e){if(2===_e)return evalFile('{file_path}/ext1.js')}", {}, {
        'ext1.js': '(typeof localStorage)',
        't.xml': '<uiView><onLoad>trace(typeof localStorage)</onLoad></uiView>',
      }),
      { display: 'l' },
    );
    assert.equal(app.call('onLoad'), 'undefined');
    app.openView('t');
    assert.deepEqual(traces(app), ['undefined']);
    app.dispose();
  });

  it('rejects storage values on UI1, but not an empty object', async () => {
    await assert.rejects(App.load(withData(), { display: 'l', storage: { k: 1 } }), /display l has no localStorage/);
    (await App.load(withData(), { display: 'l', storage: {} })).dispose();
  });

  it('rejects an unknown display', async () => {
    await assert.rejects(App.load(withData(), { display: 'Q' }), /unknown display "Q": use s, m, l, n, o or q/);
    await assert.rejects(App.load(withData(), { display: 'toString' }), /unknown display "toString"/);
  });
});
