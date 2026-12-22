import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { budgetVerdict, VERTICAL_BUDGET, watchUse } from '../src/index.ts';

describe('budgetVerdict', () => {
  it('fits up to fits, is close up to held or below unloaded, and too big beyond both', () => {
    const budget = { watch: 'w', stringBytes: 0, blockBytes: 0, fits: 100, held: 150, unloaded: 200 };
    assert.equal(budgetVerdict(0, 0, 0, budget), 'fits');
    assert.equal(budgetVerdict(100, 0, 0, budget), 'fits');
    assert.equal(budgetVerdict(101, 0, 0, budget), 'close');
    assert.equal(budgetVerdict(199, 0, 0, budget), 'close');
    assert.equal(budgetVerdict(200, 0, 0, budget), 'too big');
    const overlapping = { ...budget, held: 210 };
    assert.equal(budgetVerdict(210, 0, 0, overlapping), 'close');
    assert.equal(budgetVerdict(211, 0, 0, overlapping), 'too big');
  });

  it('is close for the Vertical up to what was held, though the watch unloaded less', () => {
    const { fits, held, unloaded } = VERTICAL_BUDGET;
    assert.ok(unloaded < held);
    assert.equal(budgetVerdict(fits, 0, 0), 'fits');
    assert.equal(budgetVerdict(fits + 1, 0, 0), 'close');
    assert.equal(budgetVerdict(held, 0, 0), 'close');
    assert.equal(budgetVerdict(held + 1, 0, 0), 'too big');
  });

  it('counts what the watch spends per string and per other block', () => {
    const { fits, stringBytes, blockBytes } = VERTICAL_BUDGET;
    assert.ok(stringBytes > blockBytes);
    assert.equal(watchUse(1000, 10, 4), 1000 + 4 * stringBytes + 6 * blockBytes);
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 10, 0), 'fits');
    assert.equal(budgetVerdict(fits - 10 * blockBytes, 10, 1), 'close');
    const budget = { watch: 'w', stringBytes: 10, blockBytes: 1, fits: 0, held: 0, unloaded: 0 };
    assert.equal(watchUse(100, 5, 2, budget), 123);
  });
});
