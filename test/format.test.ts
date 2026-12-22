// The format engine, with a FormatSpec written for these tests.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  App,
  convert,
  formatPattern,
  Formatter,
  type FormatRange,
  type FormatSpec,
  type NamedFormat,
} from '../src/index.ts';
import { pkg } from './helpers.ts';

const both = (ranges: FormatRange[]) => ({ metric: ranges, imperial: ranges });
const FORMATS: NamedFormat[] = [
  { name: 'Test_Count', ...both([{ limit: 99.5, decimals: 0 }]) },
  {
    name: 'Test_Speed',
    inputUnit: 'm/s',
    metric: [
      { limit: 9.95, unit: 'km/h', decimals: 1 },
      { limit: 99.5, unit: 'km/h', decimals: 0 },
    ],
    imperial: [{ limit: 99.5, unit: 'mi/h', decimals: 0 }],
  },
  {
    name: 'Test_Pace',
    inputUnit: 'm/s',
    metric: [{ limit: 599.5, unit: 's/km', pattern: "!mm'ss" }],
    imperial: [{ limit: 599.5, unit: 's/mi', pattern: "!mm'ss" }],
  },
  {
    name: 'Test_Duration',
    inputUnit: 's',
    ...both([
      { limit: 60, pattern: 'ss.f' },
      { limit: 3600, pattern: "mm'ss" },
      { limit: 360000, pattern: '!h:mm' },
    ]),
  },
  { name: 'Test_DurationMs', inputUnit: 'ms', ...both([{ limit: 60, pattern: "mm'ss.f" }]) },
  { name: 'Test_Clock', inputUnit: 's', ...both([{ limit: Infinity, pattern: '?h:mm' }]) },
  { name: 'Test_Climb', inputUnit: 'm', ...both([{ limit: 999.5, unit: 'm', signed: true, decimals: 0 }]) },
  {
    name: 'Test_Temperature',
    inputUnit: 'K',
    metric: [{ limit: 99.5, unit: '°C', decimals: 0 }],
    imperial: [{ limit: 99.5, unit: '°F', decimals: 0 }],
  },
];

describe('formats', () => {
  const spec: FormatSpec = new Map(FORMATS.map((f) => [f.name, f]));
  const metric = new Formatter(spec, 'metric');
  const imperial = new Formatter(spec, 'imperial');

  it('picks the first range the value fits, in the unit system', () => {
    assert.deepEqual(metric.format(2, 'Test_Speed'), { text: '7.2', unit: 'km/h' });
    assert.deepEqual(metric.format(10, 'Test_Speed'), { text: '36', unit: 'km/h' });
    assert.deepEqual(imperial.format(10, 'Test_Speed'), { text: '22', unit: 'mi/h' });
    assert.deepEqual(metric.format(1234, 'Test_Count'), { text: '1234' }, 'beyond the last range: the last range');
    assert.deepEqual(metric.format(293.15, 'Test_Temperature'), { text: '20', unit: '°C' });
    assert.deepEqual(imperial.format(293.15, 'Test_Temperature'), { text: '68', unit: '°F' });
    assert.deepEqual(metric.format(12, 'Test_Climb'), { text: '+12', unit: 'm' });
    assert.deepEqual(metric.format(-12, 'Test_Climb'), { text: '-12', unit: 'm' });
  });

  it('formats durations, paces and times of day with patterns', () => {
    assert.deepEqual(metric.format(45.67, 'Test_Duration'), { text: '45.6' });
    assert.deepEqual(metric.format(754, 'Test_Duration'), { text: "12'34" });
    assert.deepEqual(metric.format(90000, 'Test_Duration'), { text: '25:00' }, 'hours are not wrapped');
    assert.deepEqual(metric.format(3.2, 'Test_Pace'), { text: "05'12", unit: '/km' });
    assert.deepEqual(metric.format(42300, 'Test_DurationMs'), { text: "00'42.3" }, 'ms input, limits in seconds');
    assert.deepEqual(metric.format(86400 * 3 + 8 * 3600 + 5 * 60, 'Test_Clock'), { text: '8:05' });
    assert.equal(metric.format(0, 'Test_Pace'), undefined, 'no pace at standstill');
    assert.equal(formatPattern(125, "mm'ss"), "02'05");
    assert.equal(formatPattern(-65, "m'ss"), "-1'05");
  });

  it('keyValue and time token formats; unknown formats', () => {
    assert.deepEqual(metric.format(1, 'keyValue 0=Metric!|1=Imperial!'), { text: 'Imperial' });
    assert.deepEqual(metric.format(125, "time mm\\'ss"), { text: "02'05" });
    // 2026-12-10T14:37:00Z: the time of day, not the hours since 1970.
    assert.deepEqual(metric.format(1796913420, 'time HH:mm'), { text: '14:37' });
    assert.deepEqual(metric.format(1796913420, 'time hh:mm'), { text: '02:37' });
    assert.deepEqual(metric.format(7500, 'duration HH:mm'), { text: '02:05' });
    assert.deepEqual(metric.format(90000, 'duration h:mm'), { text: '25:00' }, 'a duration is not wrapped');
    assert.equal(metric.format(1, 'No_Such'), undefined);
    assert.equal(metric.format('x', 'Test_Count'), undefined);
  });

  it('formats dates with time token formats', () => {
    const thursday = Date.UTC(2026, 11, 3, 23, 59) / 1000;
    const formatted = (format: string) => metric.format(thursday, format)?.text;
    assert.equal(formatted('time ddd'), 'Thu');
    assert.equal(formatted('time dddd'), 'Thursday');
    assert.equal(formatted('time d MMM'), '3 Dec');
    assert.equal(formatted('time dd MMMM yyyy'), '03 December 2026');
    assert.equal(formatted('time d.M.yy HH:mm'), '3.12.26 23:59');
    assert.equal(metric.format(Date.UTC(2026, 0, 5) / 1000, 'time yyyy-MM-dd')?.text, '2026-01-05');
  });

  it('formats 12-hour, 24-hour and settings-dependent time tokens', () => {
    const at = (hour: number, format: string, formatter = metric) =>
      formatter.format(Date.UTC(2026, 11, 3, hour, 5, 9) / 1000, format)?.text;
    assert.equal(at(0, 'time h:mm tt'), '12:05 AM');
    assert.equal(at(9, 'time hh:mm tt'), '09:05 AM');
    assert.equal(at(12, 'time h:mm tt'), '12:05 PM');
    assert.equal(at(23, 'time h:mm tt'), '11:05 PM');
    assert.equal(at(0, 'time H:mm'), '0:05');
    assert.equal(at(14, 'time ?h:mm'), '14:05');
    assert.equal(at(9, 'time ?hh:mm'), '09:05');
    assert.equal(at(14, 'time ?tt'), '', 'no AM/PM on a 24-hour clock');
    assert.equal(at(14, 'time ?D'), '3.12.');
    assert.equal(at(14, 'time ?DD'), '3.12.2026');
    assert.equal(at(14, 'time ?D', imperial), '12/3');
    assert.equal(at(14, 'time ?DD', imperial), '12/3/2026');
    assert.equal(at(14, 'time mm'), '05', 'minutes of the hour');
    assert.equal(at(14, 'time ss'), '09', 'seconds of the minute');
  });

  it('converts units, leaving pairs it does not know', () => {
    assert.ok(Math.abs(convert(1609.344, 'm', 'mi') - 1) < 1e-9);
    assert.ok(Math.abs(convert(273.15, 'K', '°C')) < 1e-9);
    assert.equal(convert(5, 'J', 'knm'), 5);
    assert.equal(convert(5, 'm', 'kcal'), 5);
  });

  it('formats evals and formatValue in an app, with the unit system as /Settings/Unit/UnitsMode', async () => {
    const xml =
      '<uiView><eval><input>/S</input><outputFormat>Test_Speed</outputFormat></eval>' +
      "<eval><input>/S</input><outputFormat>script x =&gt; formatValue(x * 3600, 'Test_Duration')</outputFormat>" +
      '</eval></uiView>';
    const main = "var u;return function(){u=formatValue(3,'Test_Speed');trace(u, formatValue(3,'Nope'))}";
    const app = await App.load(pkg(['onLoad'], main, {}, { 't.xml': xml }), {
      formats: spec,
      unitSystem: 'imperial',
      resources: { '/S': 2 },
    });
    app.call('onLoad');
    assert.deepEqual(
      app.log.map((e) => [e.kind, e.text]),
      [
        ['approximated', 'formatValue(3, "Nope")'],
        ['trace', '7 3'],
      ],
    );
    app.openView('t');
    assert.deepEqual(app.ui.formats, [
      { input: '/S', format: 'Test_Speed', value: 2, text: '4', unit: 'mi/h' },
      { input: '/S', format: "script x => formatValue(x * 3600, 'Test_Duration')", value: '2:00' },
    ]);
    assert.equal(app.resources.get('/Settings/Unit/UnitsMode', 0), 1);
    app.dispose();
  });
});
