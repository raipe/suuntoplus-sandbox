import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App, arrowToFunction, parseXml, templateGraphs, templateScripts } from '../src/index.ts';
import { pkg } from './helpers.ts';

const traces = (app: App) => app.log.filter((e) => e.kind === 'trace').map((e) => `${e.callback}: ${e.text}`);

// The build's form of: <uiView onLoad="..." onActivate="..." onDeactivate="..."> with a canvas, an eval
// element with a script outputFormat, and a button.
const TEMPLATE = `<?xml version="1.0"?><uiView>
<onLoad>var opened=0;function draw(ctx){trace('draw',ctx.width);}</onLoad>
<onActivate>opened++;trace('activate',opened);$.subscribe('/S',function(v){trace('s',v)});</onActivate>
<onDeactivate>trace('deactivate');</onDeactivate>
<div><object><id>cnv</id><type>canvas</type><build>ctx =&gt; draw(ctx)</build></object>
<eval><input>Zapp/{zapp_index}/Output/n</input>
<outputFormat>script x =&gt; (trace('fmt',x), x &lt; 0 ? '-' : 'ok')</outputFormat></eval></div>
<userInput><pushButton><name>up</name>
<onClick>$.put('/Zapp/{zapp_index}/Event',1,null,'int32');control('#cnv','REFRESH');</onClick></pushButton>
</userInput></uiView>`;

describe('templates', () => {
  it('parses the build XML, decoding entities', () => {
    const doc = parseXml('<?xml version="1.0"?><a><b>x &lt; y &amp;&#65;</b><c/></a>');
    const a = doc.children[0]!;
    assert.equal(a.name, 'a');
    assert.deepEqual(a.children.map((c) => c.name), ['b', 'c']);
    assert.equal(a.children[0]!.text, 'x < y &A');
    assert.throws(() => parseXml('<a><b></a>'), /unexpected <\/a>/);
  });

  it('keeps the order of text and child elements', () => {
    const a = parseXml('<a>AB<br />C<![CDATA[&]]>D<b>x</b></a>').children[0]!;
    assert.equal(a.text, 'ABC&D');
    assert.deepEqual(
      a.content.map((c) => (typeof c === 'string' ? c : `<${c.name}>`)),
      ['AB', '<br>', 'C&D', '<b>'],
    );
  });

  it('finds the scripts in document order', () => {
    assert.deepEqual(
      templateScripts(TEMPLATE).map((s) => [s.kind, s.detail ?? '', s.id ?? '']),
      [
        ['onLoad', '', ''],
        ['onActivate', '', ''],
        ['onDeactivate', '', ''],
        ['build', 'canvas', 'cnv'],
        ['button', 'up onClick', ''],
      ],
    );
  });

  it('finds graphs with defaults, metric fallbacks and invalid numbers', () => {
    const xml =
      '<uiView><graph><type>line</type><input>Zapp/{zapp_index}/Output/sin</input><min>-1</min><max>1</max>' +
      '<slack>0.1</slack><id>g</id></graph>' +
      '<div><graph><type>bar</type><inputType>get value</inputType><input>/X/%d</input><minMetric>2</minMetric>' +
      '<max>abc</max><grid>three lines</grid></graph></div></uiView>';
    assert.deepEqual(templateGraphs(xml), [
      {
        type: 'line',
        input: 'Zapp/{zapp_index}/Output/sin',
        inputType: 'subscribe',
        grid: 'none',
        minType: 'autoscale',
        maxType: 'autoscale',
        min: -1,
        max: 1,
        slack: 0.1,
        id: 'g',
        fill: false,
        stroke: false,
        invalid: [],
      },
      {
        type: 'bar',
        input: '/X/%d',
        inputType: 'get value',
        grid: 'three lines',
        minType: 'autoscale',
        maxType: 'autoscale',
        min: 2,
        slack: 0,
        fill: false,
        stroke: false,
        invalid: ['max'],
      },
    ]);
  });

  it('notes whether a graph has a fill and a stroke colour', () => {
    const style = (props: string) => `<graph><type>bar</type><input>/A</input><style>${props}</style></graph>`;
    const colour = '<r>1</r><g>0</g><b>0</b>';
    const xml =
      '<uiView>' +
      style(`<fill-color>${colour}</fill-color><stroke>${colour}</stroke>`) +
      style(`<fill>${colour}</fill><stroke-width><pixel>2</pixel></stroke-width>`) +
      style(`<stroke-color>${colour}</stroke-color>`) +
      '</uiView>';
    assert.deepEqual(
      templateGraphs(xml).map((g) => [g.fill, g.stroke]),
      [
        [true, true],
        [true, false],
        [false, true],
      ],
    );
  });

  it('converts the documented "name => expression" form to ES5, and nothing else', () => {
    assert.equal(arrowToFunction('ctx => f(ctx)'), '(function(ctx){return (f(ctx)\n);})');
    assert.equal(arrowToFunction(' x=>x*2 '), '(function(x){return (x*2\n);})');
    assert.equal(arrowToFunction('x => ( x*2 );'), arrowToFunction('x => ( x*2 )'));
    for (const s of ['(a, b) => a', '(x) => x', 'x => { return x }', 'x =>', 'x => ;', 'f(1)']) {
      assert.throws(() => arrowToFunction(s), /unsupported script syntax/, s);
    }
  });
});

describe('views', () => {
  it('runs the view scripts, button handlers and outputFormat scripts', async () => {
    const app = await App.load(
      pkg(
        ['evaluate', 'onEvent'],
        'var n=0;return function(_e,_,_d){if(_e==1)_[0]=++n;else trace("event",_d)}',
        { out: [{ name: 'n' }] },
        { 't.xml': TEMPLATE },
      ),
      { resources: { '/S': 5 }, display: 'o' },
    );
    app.openView('t');
    assert.equal(app.openTemplate, 't.xml');
    assert.deepEqual(traces(app), [
      't.xml onActivate: activate 1',
      'subscription: s 5',
      't.xml build: draw 280',
      't.xml outputFormat: fmt undefined',
      't.xml outputFormat: fmt undefined',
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
    const app = await App.load(
      pkg([], 'return function(){}', {}, { 't.xml': '<uiView><onActivate>null.x</onActivate></uiView>' }),
    );
    app.openView('t');
    assert.equal(app.memory().callbacks['t.xml onActivate']?.errors, 1);
    assert.equal(app.log[0]?.kind, 'error');
    assert.throws(() => app.openView('nope'), /no template nope.xml/);
    app.dispose();
  });

  it('reports build and outputFormat scripts in an unsupported form as errors', async () => {
    const xml =
      '<uiView><object><type>canvas</type><build>(c) =&gt; 1</build></object>' +
      '<eval><input>/X</input><outputFormat>script x =&gt; [1].map(v =&gt; v)</outputFormat></eval></uiView>';
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }), { resources: { '/X': 1 } });
    app.openView('t');
    const errors = app.log.filter((e) => e.kind === 'error');
    assert.equal(errors.length, 2);
    assert.match(errors[0]!.text, /unsupported script syntax.*\(c\) => 1/);
    assert.equal(errors[0]!.callback, 't.xml build');
    assert.equal(errors[1]!.callback, 't.xml outputFormat'); // inner arrow: Duktape's SyntaxError
    app.dispose();
  });

  it('keeps what the display shows: format results, setText/setStyle, navigation', async () => {
    const xml =
      '<uiView><eval><input>/A</input><outputFormat>script x =&gt; x + " km"</outputFormat></eval>' +
      '<eval><input>/B</input><outputFormat>script x =&gt; [1].map(v =&gt; v)</outputFormat></eval>' +
      '<eval><input>/A</input><outputFormat>Count_Threedigits</outputFormat></eval>' +
      "<userInput><pushButton><name>down</name><onClick>next('uiViewSet');navigate('#menu', 2, true);" +
      "setStyle('#t *', 'visibility', 'VISIBLE');setText('#t', 7)</onClick></pushButton></userInput></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }), {
      resources: { '/A': 3, '/B': 1 },
    });
    app.openView('t');
    // Every eval, in document order: a script that does not compile shows nothing; a named format
    // without a spec, the plain value.
    assert.deepEqual(app.ui.formats, [
      { input: '/A', format: 'script x => x + " km"', value: '3 km' },
      { input: '/B', format: 'script x => [1].map(v => v)', value: undefined },
      { input: '/A', format: 'Count_Threedigits', value: 3 },
    ]);
    app.resources.set('/A', 4);
    app.tick();
    assert.equal(app.ui.formats[0]!.value, '4 km');

    app.pressButton('down');
    assert.equal(app.ui.texts.get('#t'), '7');
    assert.equal(app.ui.styles.get('#t *')?.get('visibility'), 'VISIBLE');
    assert.deepEqual(app.ui.takeCommands(), [
      { kind: 'next', target: 'uiViewSet', args: [] },
      { kind: 'navigate', target: '#menu', args: [2, true] },
    ]);
    assert.deepEqual(app.ui.takeCommands(), [], 'taken once');

    app.closeView();
    assert.equal(app.ui.texts.size, 0);
    assert.deepEqual(app.ui.formats, []);
    app.dispose();
  });

  it('setVis sets visibility, and a transformation is a CSS rotation in turns', async () => {
    const xml =
      "<uiView><onLoad>setVis('#a', 1);setVis('#b', false);" +
      "setStyle('#c', 'TRANSFORMCONTENT', transformation().rotate(.5))</onLoad></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    assert.deepEqual(app.log.filter((e) => e.kind === 'error'), []);
    assert.equal(app.ui.styles.get('#a')?.get('visibility'), 'VISIBLE');
    assert.equal(app.ui.styles.get('#b')?.get('visibility'), 'HIDDEN');
    assert.equal(app.ui.styles.get('#c')?.get('TRANSFORMCONTENT'), 'rotate(0.5turn)');
    app.dispose();
  });

  it('a transformation is a new object each call, chains, and has no string value, as on the watch', async () => {
    const script = [
      'var a = transformation(), b = transformation();',
      "systemEvent('same ', '' + (a === b));",
      'a.foo = 1;',
      "systemEvent('shared ', '' + transformation().foo);",
      "systemEvent('direct ', typeof transformation().rotate(.5));",
      "try { '' + a.rotate(.5); } catch (e) { systemEvent('value ', e.name); }",
      "systemEvent('self ', '' + (a.rotate(.5) === a));",
      "var k = ''; for (var p in transformation()) k += p + ',';",
      "systemEvent('keys ', k);",
      "systemEvent('chain ', '' + (a.translate(1, 2) === a && a.scale(2) === a && a.skew(.1) === a));",
      "try { a.apply(); } catch (e) { systemEvent('apply ', e.name); }",
      "setStyle('#c', 'TRANSFORMCONTENT', transformation().rotate(.25).rotate(-.5));",
      "setStyle('#d', 'TRANSFORMCONTENT', transformation().translate(1, 2).rotate(.5));",
    ].join('\n');
    const xml = `<uiView><onLoad>${script}</onLoad></uiView>`;
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    assert.deepEqual(app.log.filter((e) => e.kind === 'error'), []);
    assert.deepEqual(
      app.log.filter((e) => e.kind === 'systemEvent').map((e) => e.text),
      ['same false', 'shared undefined', 'direct object', 'value TypeError', 'self true',
        'keys 0,rotate,translate,scale,skew,apply,', 'chain true', 'apply TypeError'],
    );
    assert.equal(app.ui.styles.get('#c')?.get('TRANSFORMCONTENT'), 'rotate(0.25turn) rotate(-0.5turn)');
    assert.equal(app.ui.styles.get('#d')?.get('TRANSFORMCONTENT'), 'rotate(0.5turn)');
    assert.deepEqual(
      app.log.filter((e) => e.kind === 'unimplemented').map((e) => e.text),
      ['transformation().translate(1, 2)', 'transformation().scale(2)', 'transformation().skew(0.1)',
        'transformation().translate(1, 2)'],
    );
    app.dispose();
  });

  it('gaugeControl turns an element, or elements in it, by an angle or a time of day', async () => {
    const calls = [
      "gaugeControl('#rad', Math.PI, 'radian')",
      "gaugeControl('#default', Math.PI)",
      "gaugeControl('#deg', 45, 'degree')",
      "gaugeControl('#part', 0.25, 'portion')",
      // 15:30:30
      "gaugeControl('#clock', 55830, 'hour', 'h', 'minute', 'm', 'second', 's')",
      "gaugeControl('#day', 55830, 'hour 24')",
      "gaugeControl('#local', 'local', 'hour 24')",
      "gaugeControl('#none', undefined, 'degree')",
      "gaugeControl('#text', '90', 'degree')",
      "gaugeControl('#typo', 90, 'degrees', 'a', 'degree', 'b')",
    ];
    const xml = `<uiView><onLoad>${calls.join(';')}</onLoad></uiView>`;
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }), {
      resources: { '/Dev/Time/LocalTime': 86400 * 3 + 21600 },
    });
    app.openView('t');
    assert.deepEqual(
      app.log.filter((e) => e.kind !== 'ui').map((e) => `${e.kind}: ${e.text}`),
      [
        'unimplemented: gaugeControl("#none", undefined, "degree"): the value is not a number',
        'unimplemented: gaugeControl("#text", "90", "degree"): the value is not a number',
        'unimplemented: gaugeControl("#typo", 90, "degrees", "a", "degree", "b"): unit "degrees"',
      ],
    );
    assert.deepEqual(Object.fromEntries(app.ui.rotations), {
      '#rad': 180,
      '#default': 180,
      '#deg': 45,
      '#part': 90,
      '#clock #h': 105.25,
      '#clock #m': 183,
      '#clock #s': 180,
      '#day': 232.625,
      '#local': 90,
      '#typo #b': 90,
    });
    app.closeView();
    assert.equal(app.ui.rotations.size, 0);
    app.dispose();
  });

  it('getStyle reads CSS rules by selector; element styles are not simulated', async () => {
    const xml =
      "<uiView><onActivate>setText('#c', getStyle('css:.c-green', 'color'));" +
      "setText('#none', String(getStyle('css:.nope', 'color')));" +
      "setText('#el', String(getStyle('#el', 'WIDTH', true)))</onActivate></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }), {
      css: ['.c-green {color:#1D5 !important;}', '.c-green {color:#0F5 !important;}'],
    });
    app.openView('t');
    assert.equal(app.ui.texts.get('#c'), '#0F5');
    assert.equal(app.ui.texts.get('#none'), 'undefined');
    assert.equal(app.ui.texts.get('#el'), 'undefined');
    assert.ok(app.log.some((e) => e.kind === 'unimplemented' && e.text === 'getStyle("#el", "WIDTH", true)'));
    app.dispose();
  });

  it('records canvas drawing with the drawing state, per build', async () => {
    const xml =
      "<uiView><onLoad>function draw(c){c.lineWidth=4;c.strokeStyle='#F00';c.beginPath();" +
      "c.arc(10,10,5,0,6.28);c.stroke();c.fillText('hi',1,2)}</onLoad>" +
      '<object><id>g</id><type>canvas</type><build>ctx =&gt; draw(ctx)</build></object>' +
      '<object><type>canvas</type><build>(c) =&gt; 1</build></object>' +
      "<userInput><pushButton><name>up</name><onClick>control('#g','REFRESH')</onClick></pushButton>" +
      '</userInput></uiView>';
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }), { display: 'o' });
    app.openView('t');
    const [g, broken] = [app.ui.canvases[0]!, app.ui.canvases[1]];
    assert.equal(broken, undefined, 'a build that does not compile draws nothing');
    assert.equal(g.id, 'g');
    assert.equal(g.size, 280);
    assert.deepEqual(
      g.ops.map((o) => [o.op, o.args]),
      [
        ['beginPath', []],
        ['arc', [10, 10, 5, 0, 6.28]],
        ['stroke', []],
        ['fillText', ['hi', 1, 2]],
      ],
    );
    assert.equal(g.ops[2]!.style?.lineWidth, 4);
    assert.equal(g.ops[2]!.style?.strokeStyle, '#F00');
    assert.equal(g.ops[0]!.style, undefined, 'path calls carry no style');

    app.pressButton('up');
    assert.notEqual(app.ui.canvases[0], g, 'a refresh replaces the drawing');
    assert.equal(app.ui.canvases[0]!.ops.length, 4);
    app.dispose();
  });

  it('calls onActivate and onDeactivate with this 980001, as the watch does', async () => {
    const xml =
      "<uiView><onActivate>trace('activate', this)</onActivate>" +
      "<onDeactivate>trace('deactivate', this)</onDeactivate>" +
      "<userInput><pushButton><name>up</name><onClick>trace('up', this)</onClick></pushButton></userInput></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    app.pressButton('up');
    app.closeView();
    assert.deepEqual(traces(app), [
      't.xml onActivate: activate 980001',
      't.xml up onClick: up undefined',
      't.xml onDeactivate: deactivate 980001',
    ]);
    app.dispose();
  });

  it("runs a button's onButtonEvent with the event's code just before the event's own handler", async () => {
    const xml =
      "<uiView><userInput><pushButton><name>up</name><onClick>trace('click', typeof targetData)</onClick>" +
      "<onButtonEvent>trace('event', target, targetData)</onButtonEvent></pushButton>" +
      "<pushButton><name>down</name><onClick>trace('down')</onClick></pushButton></userInput></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    for (const event of ['onLongPressStart', 'onLongPressCancel', 'onLongPressFull', 'onLongPress', 'onClick']) {
      assert.equal(app.pressButton('up', event), true, event);
    }
    assert.equal(app.pressButton('down'), true);
    assert.equal(app.pressButton('down', 'onLongPress'), false);
    assert.deepEqual(traces(app), [
      't.xml up onButtonEvent: event undefined 0',
      't.xml up onButtonEvent: event undefined 1',
      't.xml up onButtonEvent: event undefined 2',
      't.xml up onButtonEvent: event undefined 3',
      't.xml up onButtonEvent: event undefined 4',
      't.xml up onClick: click undefined',
      't.xml down onClick: down',
    ]);
    app.dispose();
  });

  it('does not run the specific handler of a view that onButtonEvent replaced', async () => {
    const xml =
      "<uiView><userInput><pushButton><name>up</name><onButtonEvent>unload('_cm')</onButtonEvent>" +
      "<onClick>trace('click')</onClick></pushButton></userInput></uiView>";
    const app = await App.load(
      pkg(['getUserInterface'], "return function(){return {template:'t'}}", {}, { 't.xml': xml }),
    );
    app.openView('t');
    assert.equal(app.pressButton('up'), true);
    assert.deepEqual(app.log.filter((e) => e.kind === 'trace' || e.kind === 'error'), []);
    app.dispose();
  });

  it('finds the onTap scripts that are not empty, and whether their view takes touches', () => {
    const xml =
      '<uiViewSet><uiView><div><onTap>a()</onTap><span><onTap> b() </onTap></span></div>' +
      '<div><onTap> </onTap></div></uiView>' +
      '<uiView><touchEnabled>false</touchEnabled><div><div><onTap>c()</onTap></div></div></uiView></uiViewSet>';
    assert.deepEqual(
      templateScripts(xml).map((s) => [s.kind, s.element, s.source, s.touchEnabled]),
      [['tap', 'div', 'a()', true], ['tap', 'span', 'b()', true], ['tap', 'div', 'c()', false]],
    );
  });

  it('runs an onTap by its number, in the scope of the view', async () => {
    const xml =
      "<uiView><onLoad>var n = 5;</onLoad><div><onTap>trace('a', n++)</onTap></div><div><onTap/></div>" +
      "<div><onTap>trace('b', n)</onTap></div></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    assert.equal(app.tap(0), false, 'no view is open');
    app.openView('t');
    assert.deepEqual([app.tap(0), app.tap(1), app.tap(2), app.tap(-1)], [true, true, false, false]);
    assert.deepEqual(traces(app), ['t.xml onTap: a 5', 't.xml onTap: b 6']);
    app.closeView();
    assert.equal(app.tap(0), false, 'the view is closed');
    app.dispose();
  });

  it('logs an onTap that fails, and keeps the numbers of the others', async () => {
    const xml =
      '<uiView><div><onTap>)(</onTap></div><div><onTap>missing()</onTap></div>' +
      "<div><onTap>trace('c')</onTap></div></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    assert.deepEqual([app.tap(0), app.tap(1), app.tap(2)], [false, true, true]);
    const errors = app.log.filter((e) => e.kind === 'error').map((e) => [e.callback, e.text.split(':')[0]]);
    assert.deepEqual(errors, [['t.xml onTap', 'SyntaxError'], ['t.xml onTap', 'ReferenceError']]);
    assert.deepEqual(traces(app), ['t.xml onTap: c']);
    app.dispose();
  });

  it('runs no onTap in a view without touch', async () => {
    const xml = "<uiView><touchEnabled>false</touchEnabled><div><onTap>trace('a')</onTap></div></uiView>";
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    app.openView('t');
    assert.equal(app.tap(0), false);
    assert.deepEqual(traces(app), []);
    app.dispose();
  });

  it('tells main.js the view mode, and opens its view when it changes', async () => {
    const view = (name: string) =>
      `<uiView><onActivate>trace('on ${name}')</onActivate><onDeactivate>trace('off ${name}')</onDeactivate></uiView>`;
    const files = { 'v0.xml': view('v0'), 'v1.xml': view('v1') };
    const body = "return function(){return {template:'v'+(+translate('[viewMode]'))}}";
    const app = await App.load(pkg(['getUserInterface'], body, {}, files), { resources: { '/A': 1 } });
    assert.equal(app.viewMode, 0);
    app.setViewMode(1);
    assert.equal(app.openTemplate, undefined);
    app.setViewMode(0);
    assert.throws(() => app.setViewMode(NaN), RangeError);
    app.openUserInterface();
    app.tick(3);
    app.resources.set('/A', 2);
    app.setViewMode(0);
    app.setViewMode(1);
    assert.equal(app.viewMode, 1);
    assert.equal(app.openTemplate, 'v1.xml');
    assert.deepEqual([app.time, app.resources.get('/A', app.time)], [3000, 2]);
    assert.deepEqual(app.log.map((e) => e.text.split(' ').slice(-2).join(' ')), ['on v0', 'off v0', 'on v1']);
    app.dispose();

    const lowPower = await App.load(pkg(['getUserInterface'], body, {}, files), { viewMode: 1 });
    lowPower.openUserInterface();
    assert.equal(lowPower.openTemplate, 'v1.xml');
    lowPower.dispose();
  });

  it('runs onLoad as a strict function per load, whose scope the other view scripts share', async () => {
    const xml =
      "<uiView><onLoad>trace('load', typeof this, typeof arguments, typeof n);var n = 1;" +
      'var show = function (x) { return x + n; };</onLoad>' +
      "<onActivate>n++;trace('activate', n)</onActivate>" +
      '<eval><input>/A</input><outputFormat>script x =&gt; show(x)</outputFormat></eval>' +
      "<userInput><pushButton><name>up</name><onClick>trace('up', n)</onClick></pushButton></userInput></uiView>";
    const app = await App.load(
      pkg(['evaluate'], 'return function(){trace("main", typeof n, typeof show)}', {}, { 't.xml': xml }),
      { resources: { '/A': 10 } },
    );
    app.openView('t');
    app.pressButton('up');
    assert.equal(app.ui.formats[0]!.value, 12);
    app.call('evaluate');
    app.openView('t');
    assert.deepEqual(traces(app), [
      't.xml onLoad: load undefined object undefined',
      't.xml onActivate: activate 2',
      't.xml up onClick: up 2',
      'evaluate: main undefined undefined',
      't.xml onLoad: load undefined object undefined',
      't.xml onActivate: activate 2',
    ]);
    app.dispose();
  });

  it("frees what onLoad made when the view's scripts are gone", async () => {
    const xml = '<uiView><onLoad>var big=new Array(301).join("xx");</onLoad></uiView>';
    const app = await App.load(pkg([], 'return function(){}', {}, { 't.xml': xml }));
    const before = app.checkpoint('before').live;
    app.openView('t');
    app.closeView();
    assert.ok(app.checkpoint('after').live - before < 100);
    app.dispose();
  });

  it("unload('_cm') opens the template getUserInterface names, without the old view's onDeactivate", async () => {
    const view = (name: string) =>
      `<uiView><onLoad>trace('load ${name}')</onLoad><onDeactivate>trace('deactivate ${name}')</onDeactivate></uiView>`;
    const app = await App.load(
      pkg(
        ['evaluate', 'getUserInterface'],
        "var t='t';return function(_e){if(_e==1){t='u';unload('_cm');unload('_cm');unload('x')}" +
          "if(_e==4096){trace('ui',t);return {template:t}}}",
        {},
        { 't.xml': view('t'), 'u.xml': view('u') },
      ),
    );
    app.call('evaluate'); // no view open: nothing to reload
    app.openView('t');
    app.call('evaluate');
    assert.equal(app.openTemplate, 'u.xml');
    assert.deepEqual(traces(app), ['t.xml onLoad: load t', 'getUserInterface: ui u', 'u.xml onLoad: load u']);
    assert.deepEqual(
      app.log.filter((e) => e.kind === 'unimplemented').map((e) => e.text),
      ['unload("x")', 'unload("x")'],
    );
    app.dispose();
  });
});
