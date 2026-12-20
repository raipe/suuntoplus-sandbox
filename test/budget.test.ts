import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { budgetVerdict, VERTICAL_BUDGET } from '../src/index.ts';

describe('budgetVerdict', () => {
  it('fits up to fits, is close below unloaded, and too big from it', () => {
    const { fits, held, unloaded } = VERTICAL_BUDGET;
    assert.equal(budgetVerdict(0), 'fits');
    assert.equal(budgetVerdict(fits), 'fits');
    assert.equal(budgetVerdict(fits + 1), 'close');
    assert.equal(budgetVerdict(held), 'close');
    assert.equal(budgetVerdict(unloaded - 1), 'close');
    assert.equal(budgetVerdict(unloaded), 'too big');
  });

  it('takes another budget', () => {
    assert.equal(budgetVerdict(150, { watch: 'w', fits: 100, held: 150, unloaded: 200 }), 'close');
  });
});
