import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, Formatter, graphRange, gridLabels, type FormatSpec, type GraphRangeOptions } from '../src/index.ts';
import { pkg } from './helpers.ts';

const auto: GraphRangeOptions = { minType: 'autoscale', maxType: 'autoscale' };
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
    const o = { min: -1, max: 1, minType: 'flexible', maxType: 'flexible' };
    assert.deepEqual(graphRange([-2, 0.5], o), { min: -2, max: 1 });
  });

  it('fixed keeps the suggestion', () => {
    const o = { min: -0.5, max: 1.5, minType: 'fixed', maxType: 'fixed' };
    assert.deepEqual(graphRange([-5, 5], o), { min: -0.5, max: 1.5 });
  });

  it('fixed without a suggestion is autoscale', () => {
    assert.deepEqual(graphRange([2, 4], { minType: 'fixed', maxType: 'fixed' }), { min: 2, max: 4 });
  });

  it('rounds the ends that are not fixed outward to whole numbers', () => {
    assert.deepEqual(graphRange([0.6, 9.4], auto), { min: 0, max: 10 });
    assert.deepEqual(graphRange([0.01, 0.02], auto), { min: 0, max: 1 });
    assert.deepEqual(graphRange([-0.99, 0.997], auto), { min: -1, max: 1 });
    assert.deepEqual(graphRange([], { ...auto, min: 0.5, max: 2.5 }), { min: 0, max: 3 });
    assert.deepEqual(graphRange([0.3, 1234.5], { min: 0.5, minType: 'fixed', maxType: 'autoscale' }), {
      min: 0.5,
      max: 1235,
    });
  });

  it('keeps a fixed end that the data does not reach, with the other end beyond it', () => {
    assertRange(graphRange([80, 85], { min: 100, minType: 'fixed', maxType: 'autoscale' }), 100, 120);
    assertRange(graphRange([80, 85], { max: 50, minType: 'autoscale', maxType: 'fixed' }), 40, 50);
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

  it('labels with the auto format have three decimals', () => {
    const labels = gridLabels({ min: 0, max: 1235 }, 'three lines', metric, 'auto');
    assert.deepEqual(labels.map((l) => l.text), ['1235.000', '617.500', '0.000']);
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

// evaluate sets output v to 0, 2, 4, ... on successive ticks.
const COUNTING = 'var t=0;return function(_e,_){if(1===_e){_[0]=t;t+=2}}';
const lineGraph = (input: string, extra = '') =>
  `<graph><type>line</type><input>${input}</input><grid>three lines</grid>${extra}</graph>`;
const OUTPUT_GRAPH = lineGraph('Zapp/{zapp_index}/Output/v', '<id>g</id>');

async function appWith(body: string): Promise<App> {
  const xml = `<?xml version="1.0"?><uiView>${body}</uiView>`;
  const app = await App.load(pkg(['evaluate'], COUNTING, { out: [{ name: 'v' }] }, { 't.xml': xml }));
  app.openView('t');
  return app;
}

describe('graphs in an app', () => {
  it('samples once when the view opens and once per tick', async () => {
    const app = await appWith(OUTPUT_GRAPH);
    assert.equal(app.ui.graphs.length, 1);
    assert.equal(app.ui.graphs[0]!.samples.length, 1);
    assert.equal(app.ui.graphs[0]!.window, 30);
    app.tick(3);
    const g = app.ui.graphs[0]!;
    assert.deepEqual(g.samples.slice(-3), [0, 2, 4]);
    assert.deepEqual(g.range, { min: 0, max: 4 });
    assert.deepEqual(g.gridLabels.map((l) => l.text), ['4', '2', '0']);
    assert.equal(g.id, 'g');
    assert.equal(g.type, 'line');
    app.dispose();
  });

  it('keeps a window of 30 samples', async () => {
    const app = await appWith(OUTPUT_GRAPH);
    app.tick(40);
    assert.equal(app.ui.graphs[0]!.samples.length, 30);
    assert.equal(app.ui.graphs[0]!.samples.at(-1), 78);
    app.dispose();
  });

  it('replaces graph data instead of changing it', async () => {
    const app = await appWith(OUTPUT_GRAPH);
    const before = app.ui.graphs[0]!;
    const samples = [...before.samples];
    app.tick();
    assert.notEqual(app.ui.graphs[0], before);
    assert.deepEqual(before.samples, samples);
    app.dispose();
  });

  it('takes no sample when time advances without a tick', async () => {
    const app = await appWith(OUTPUT_GRAPH);
    app.advance(500);
    assert.equal(app.ui.graphs[0]!.samples.length, 1);
    app.dispose();
  });

  it('has gaps and no range for an input without a value', async () => {
    const app = await appWith(lineGraph('/Nope'));
    app.tick(2);
    const g = app.ui.graphs[0]!;
    assert.deepEqual(g.samples, [null, null, null]);
    assert.equal(g.range, undefined);
    assert.deepEqual(g.gridLabels, []);
    assert.deepEqual(app.log.filter((e) => e.kind === 'error'), []);
    app.dispose();
  });

  it('starts an empty window when the view opens again', async () => {
    const app = await appWith(OUTPUT_GRAPH);
    app.tick(3);
    app.openView('t');
    assert.equal(app.ui.graphs[0]!.samples.length, 1);
    app.dispose();
  });

  it('samples graphs on every page; graphs it does not simulate have a reason', async () => {
    const app = await appWith(
      `<uiViewSet><div>${OUTPUT_GRAPH}</div>` +
        '<div><graph><type>bar</type><inputType>get value</inputType><input>/X/%d</input></graph>' +
        `${lineGraph('Zapp/{zapp_index}/Output/v')}</div></uiViewSet>`,
    );
    app.tick(2);
    const [first, unsupported, last] = app.ui.graphs;
    assert.equal(app.ui.graphs.length, 3);
    assert.equal(first!.samples.length, 3);
    assert.equal(last!.samples.length, 3);
    assert.equal(unsupported!.unsupported, 'get value');
    assert.deepEqual(unsupported!.samples, []);
    assert.deepEqual(
      app.log.filter((e) => e.text.includes('graph')).map((e) => [e.kind, e.text]),
      [['unimplemented', 'graph inputType "get value"']],
    );
    app.dispose();
  });

  it('gives a reason for a missing or unknown type, and logs attributes that are not numbers', async () => {
    const app = await appWith(
      '<graph><input>/A</input></graph><graph><type>pie</type><input>/A</input><max>x</max></graph>',
    );
    assert.deepEqual(app.ui.graphs.map((g) => g.unsupported), ['type (none)', 'type pie']);
    assert.deepEqual(
      app.log.filter((e) => e.text.includes('graph')).map((e) => [e.kind, e.text]),
      [
        ['unimplemented', 'graph type "(none)"'],
        ['ui', 'graph attribute max: not a number'],
        ['unimplemented', 'graph type "pie"'],
      ],
    );
    app.dispose();
  });

  it('gives a reason for script, empty and multiple inputs', async () => {
    const app = await appWith(
      lineGraph('(x =&gt; x * 2)') + lineGraph('-') + lineGraph('/A /B') + lineGraph('/A (x =&gt; [1, 2][x])'),
    );
    assert.deepEqual(
      app.ui.graphs.map((g) => g.unsupported),
      ['script input', 'input -', 'multiple inputs', 'multiple inputs'],
    );
    assert.deepEqual(
      app.log.filter((e) => e.text.includes('graph')).map((e) => e.text),
      ['graph script input', 'graph input -', 'graph multiple inputs', 'graph multiple inputs'],
    );
    app.dispose();
  });

  it('separate bars without both a fill and a stroke colour keep their data but show no bars', async () => {
    const colour = '<r>1</r><g>0</g><b>0</b>';
    const bars = (style: string) =>
      `<graph><type>separate bars</type><input>Zapp/{zapp_index}/Output/v</input><style>${style}</style></graph>`;
    const fill = `<fill-color>${colour}</fill-color>`;
    const app = await appWith(bars(fill) + bars(`${fill}<stroke-color>${colour}</stroke-color>`));
    app.tick(2);
    const [fillOnly, both] = app.ui.graphs;
    assert.equal(fillOnly!.noMarks, 'separate bars need both a fill and a stroke colour');
    assert.equal(fillOnly!.samples.length, 3);
    assert.ok(fillOnly!.range);
    assert.equal(both!.noMarks, undefined);
    assert.deepEqual(
      app.log.filter((e) => e.text.includes('graph')).map((e) => [e.kind, e.text]),
      [['ui', 'graph separate bars need both a fill and a stroke colour']],
    );
    app.dispose();
  });

  it('REFRESH leaves the samples of a subscribe graph', async () => {
    const app = await appWith(
      `${OUTPUT_GRAPH}<userInput><pushButton><name>up</name><onClick>control('#g','REFRESH');</onClick>` +
        '</pushButton></userInput>',
    );
    app.tick(3);
    const samples = app.ui.graphs[0]!.samples;
    assert.equal(app.pressButton('up'), true);
    assert.deepEqual(app.ui.graphs[0]!.samples, samples);
    app.dispose();
  });
});
