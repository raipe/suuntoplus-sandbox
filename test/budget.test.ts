import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { budgetVerdict, VERTICAL_BUDGET, watchUse } from '../src/index.ts';

describe('budgetVerdict', () => {
  it('fits up to fits, is close up to held or below unloaded, and too big beyond both', () => {
    const budget = { watch: 'w', blockBytes: 0, fits: 100, held: 150, unloaded: 200 };
    assert.equal(budgetVerdict(0, 0, budget), 'fits');
    assert.equal(budgetVerdict(100, 0, budget), 'fits');
    assert.equal(budgetVerdict(101, 0, budget), 'close');
    assert.equal(budgetVerdict(199, 0, budget), 'close');
    assert.equal(budgetVerdict(200, 0, budget), 'too big');
    const overlapping = { ...budget, held: 210 };
    assert.equal(budgetVerdict(210, 0, overlapping), 'close');
    assert.equal(budgetVerdict(211, 0, overlapping), 'too big');
  });

  it('is close for the Vertical up to what was held, though the watch unloaded less', () => {
    const { fits, held, unloaded } = VERTICAL_BUDGET;
    assert.ok(unloaded < held);
    assert.equal(budgetVerdict(fits, 0), 'fits');
    assert.equal(budgetVerdict(fits + 1, 0), 'close');
    assert.equal(budgetVerdict(held, 0), 'close');
    assert.equal(budgetVerdict(held + 1, 0), 'too big');
  });

  it('counts what the watch spends per block', () => {
    const { fits, blockBytes } = VERTICAL_BUDGET;
    assert.equal(watchUse(1000, 10), 1000 + 10 * blockBytes);
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 10), 'fits');
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 11), 'close');
    assert.equal(watchUse(100, 5, { watch: 'w', blockBytes: 10, fits: 0, held: 0, unloaded: 0 }), 150);
  });
});
