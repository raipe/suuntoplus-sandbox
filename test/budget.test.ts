import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { budgetVerdict, VERTICAL_BUDGET, watchUse } from '../src/index.ts';

describe('budgetVerdict', () => {
  it('fits up to fits, is close below unloaded, and too big from it', () => {
    const { fits, held, unloaded } = VERTICAL_BUDGET;
    assert.equal(budgetVerdict(0, 0), 'fits');
    assert.equal(budgetVerdict(fits, 0), 'fits');
    assert.equal(budgetVerdict(fits + 1, 0), 'close');
    assert.equal(budgetVerdict(held, 0), 'close');
    assert.equal(budgetVerdict(unloaded - 1, 0), 'close');
    assert.equal(budgetVerdict(unloaded, 0), 'too big');
  });

  it('counts what the watch spends per block', () => {
    const { fits, blockBytes } = VERTICAL_BUDGET;
    assert.equal(watchUse(1000, 10), 1000 + 10 * blockBytes);
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 10), 'fits');
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 11), 'close');
  });

  it('takes another budget', () => {
    const budget = { watch: 'w', blockBytes: 10, fits: 100, held: 150, unloaded: 200 };
    assert.equal(budgetVerdict(100, 5, budget), 'close');
    assert.equal(watchUse(100, 5, budget), 150);
  });
});
