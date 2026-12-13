import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Formatter, graphRange, gridLabels, type FormatSpec, type GraphRangeOptions } from '../src/index.ts';

const auto: GraphRangeOptions = { minType: 'autoscale', maxType: 'autoscale', slack: 0 };
const metric = new Formatter(undefined, 'metric');

function assertRange(actual: { min: number; max: number } | undefined, min: number, max: number) {
  assert.ok(actual, 'a range');
  assert.ok(Math.abs(actual.min - min) < 1e-9, `min ${actual.min}, expected ${min}`);
  assert.ok(Math.abs(actual.max - max) < 1e-9, `max ${actual.max}, expected ${max}`);
}

describe('graph range', () => {
  it('autoscale follows the data', () => {
    assert.deepEqual(graphRange([1, 3, null, 2], { ...auto, min: 0, max: 10 }), { min: 1, max: 3 });
  });

  it('autoscale without samples uses the suggestions', () => {
    assert.deepEqual(graphRange([], { ...auto, min: -1, max: 1 }), { min: -1, max: 1 });
    assert.equal(graphRange([null], auto), undefined);
  });

  it('flexible widens the suggestion to the data', () => {
    const o = { min: -1, max: 1, minType: 'flexible', maxType: 'flexible', slack: 0 };
    assert.deepEqual(graphRange([-2, 0.5], o), { min: -2, max: 1 });
  });

  it('fixed keeps the suggestion, without slack', () => {
    const o = { min: -1, max: 1, minType: 'fixed', maxType: 'fixed', slack: 0.5 };
    assert.deepEqual(graphRange([-5, 5], o), { min: -1, max: 1 });
  });

  it('fixed without a suggestion is autoscale', () => {
    assert.deepEqual(graphRange([2, 4], { minType: 'fixed', maxType: 'fixed', slack: 0 }), { min: 2, max: 4 });
  });

  it('slack widens the ends that are not fixed', () => {
    const o = { min: 0, minType: 'fixed', maxType: 'autoscale', slack: 0.1 };
    assertRange(graphRange([0, 10], o), 0, 11);
  });

  it('widens a range of equal samples', () => {
    assertRange(graphRange([2, 2], auto), 1.8, 2.2);
    assertRange(graphRange([0], auto), -1, 1);
  });
});

describe('graph grid labels', () => {
  it('labels the grid lines top to bottom', () => {
    const three = gridLabels({ min: 0, max: 2 }, 'three lines', metric);
    assert.deepEqual(three.map((l) => l.value), [2, 1, 0]);
    assert.deepEqual(three.map((l) => l.text), ['2', '1', '0']);
    assert.deepEqual(gridLabels({ min: 0, max: 2 }, 'center line', metric).map((l) => l.value), [1]);
    assert.deepEqual(gridLabels({ min: 0, max: 2 }, 'none', metric), []);
    assert.deepEqual(gridLabels(undefined, 'three lines', metric), []);
    assert.equal(gridLabels({ min: 0, max: 0.123456 }, 'center line', metric)[0]!.text, '0.0617');
  });

  it('formats labels in the unit system, from the input unit', () => {
    const spec: FormatSpec = new Map([
      [
        'Test_Speed',
        {
          name: 'Test_Speed',
          inputUnit: 'm/s',
          metric: [{ limit: 99.5, unit: 'km/h', decimals: 0 }],
          imperial: [{ limit: 99.5, unit: 'mi/h', decimals: 0 }],
        },
      ],
    ]);
    const imperial = new Formatter(spec, 'imperial');
    assert.deepEqual(gridLabels({ min: 0, max: 4 }, 'center line', imperial, 'Test_Speed'), [
      { value: 2, text: '4', unit: 'mi/h' },
    ]);
  });
});
