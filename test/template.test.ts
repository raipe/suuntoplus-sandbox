import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, CALLBACKS, arrowToFunction, parseXml, templateScripts, type CallbackName, type FeaPackage, type Manifest } from '../src/index.ts';

const encoder = new TextEncoder();

function pkg(callbacks: CallbackName[], body: string, files: Record<string, string>, manifest: Partial<Manifest> = {}): FeaPackage {
  const mask = callbacks.reduce((m, c) => m | CALLBACKS[c], 0);
  const mainJs = encoder.encode(`// ${mask}\n${body}`);
  const all = new Map(Object.entries(files).map(([k, v]) => [k, encoder.encode(v)]));
  all.set('main.js', mainJs);
  return { manifest: { name: 'test', ...manifest }, mainJs, callbacks, files: all };
}

const traces = (app: App) => app.log.filter((e) => e.kind === 'trace').map((e) => `${e.callback}: ${e.text}`);

// The build's form of: <uiView onLoad="..." onActivate="..." onDeactivate="..."> with a canvas, an eval
// element with a script outputFormat, and a button.
const TEMPLATE = `<?xml version="1.0"?><uiView><onLoad>var opened=0;function draw(ctx){trace('draw',ctx.width);}</onLoad>
<onActivate>opened++;trace('activate',opened);$.subscribe('/S',function(v){trace('s',v)});</onActivate>
<onDeactivate>trace('deactivate');</onDeactivate>
<div><object><id>cnv</id><type>canvas</type><build>ctx =&gt; draw(ctx)</build></object>
<eval><input>Zapp/{zapp_index}/Output/n</input><outputFormat>script x =&gt; (trace('fmt',x), x &lt; 0 ? '-' : 'ok')</outputFormat></eval></div>
<userInput><pushButton><name>up</name><onClick>$.put('/Zapp/{zapp_index}/Event',1,null,'int32');control('#cnv','REFRESH');</onClick></pushButton></userInput></uiView>`;

describe('templates', () => {
  it('parses the build XML, decoding entities', () => {
    const doc = parseXml('<?xml version="1.0"?><a><b>x &lt; y &amp;&#65;</b><c/></a>');
    const a = doc.children[0]!;
    assert.equal(a.name, 'a');
    assert.deepEqual(a.children.map((c) => c.name), ['b', 'c']);
    assert.equal(a.children[0]!.text, 'x < y &A');
    assert.throws(() => parseXml('<a><b></a>'), /unexpected <\/a>/);
  });

  it('finds the scripts in document order', () => {
    assert.deepEqual(
      templateScripts(TEMPLATE).map((s) => [s.kind, s.detail ?? '', s.id ?? '']),
      [
        ['onLoad', '', ''],
        ['onActivate', '', ''],
        ['onDeactivate', '', ''],
        ['build', 'canvas', 'cnv'],
        ['outputFormat', 'Zapp/{zapp_index}/Output/n', ''],
        ['button', 'up onClick', ''],
      ],
    );
  });

  it('converts the documented "name => expression" form to ES5, and nothing else', () => {
    assert.equal(arrowToFunction('ctx => f(ctx)'), '(function(ctx){return (f(ctx)\n);})');
    assert.equal(arrowToFunction(' x=>x*2 '), '(function(x){return (x*2\n);})');
    for (const s of ['(a, b) => a', '(x) => x', 'x => { return x }', 'x =>', 'f(1)']) {
      assert.throws(() => arrowToFunction(s), /unsupported script syntax/, s);
    }
  });
});

describe('views', () => {
  it('runs the view scripts, button handlers and outputFormat scripts', async () => {
    const app = await App.load(
      pkg(['evaluate', 'onEvent'], 'var n=0;return function(_e,_,_d){if(_e==1)_[0]=++n;else trace("event",_d)}', { 't.xml': TEMPLATE }, {
        out: [{ name: 'n' }],
      }),
      { resources: { '/S': 5 }, canvasSize: 280 },
    );
    app.openView('t');
    assert.equal(app.openTemplate, 't.xml');
    assert.deepEqual(traces(app), [
      't.xml onActivate: activate 1',
      'subscription: s 5',
      't.xml build: draw 280',
      't.xml outputFormat: fmt 0',
    ]);

    app.log.length = 0;
    app.tick();
    assert.deepEqual(traces(app), ['t.xml outputFormat: fmt 1']);

    app.log.length = 0;
    assert.equal(app.pressButton('up'), true);
    assert.equal(app.pressButton('down'), false);
    assert.deepEqual(traces(app), ['t.xml build: draw 280', 'onEvent: event 1']);

    app.log.length = 0;
    app.closeView();
    app.resources.set('/S', 6); // the view's subscription is gone
    app.tick();
    assert.deepEqual(traces(app), ['t.xml onDeactivate: deactivate']);
    assert.equal(app.openTemplate, undefined);
    assert.ok(app.memory().callbacks['t.xml onLoad']);
    app.dispose();
  });

  it('logs and counts view script errors without throwing', async () => {
    const app = await App.load(pkg([], 'return function(){}', { 't.xml': '<uiView><onActivate>null.x</onActivate></uiView>' }));
    app.openView('t');
    assert.equal(app.memory().callbacks['t.xml onActivate']?.errors, 1);
    assert.equal(app.log[0]?.kind, 'error');
    assert.throws(() => app.openView('nope'), /no template nope.xml/);
    app.dispose();
  });

  it('reports build and outputFormat scripts in an unsupported form as errors', async () => {
    const xml = '<uiView><object><type>canvas</type><build>(c) =&gt; 1</build></object><eval><input>/X</input><outputFormat>script x =&gt; [1].map(v =&gt; v)</outputFormat></eval></uiView>';
    const app = await App.load(pkg([], 'return function(){}', { 't.xml': xml }), { resources: { '/X': 1 } });
    app.openView('t');
    const errors = app.log.filter((e) => e.kind === 'error');
    assert.equal(errors.length, 2);
    assert.match(errors[0]!.text, /unsupported script syntax.*\(c\) => 1/);
    assert.equal(errors[0]!.callback, 't.xml build');
    assert.equal(errors[1]!.callback, 't.xml outputFormat'); // inner arrow: Duktape's SyntaxError
    app.dispose();
  });

  it('view memory counts: globals from onLoad stay after the view closes', async () => {
    const app = await App.load(pkg([], 'return function(){}', { 't.xml': '<uiView><onLoad>var big=new Array(500).join("x");</onLoad></uiView>' }));
    const before = app.checkpoint('before').live;
    app.openView('t');
    app.closeView();
    assert.ok(app.checkpoint('after').live - before > 500);
    app.dispose();
  });
});
