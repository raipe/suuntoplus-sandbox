import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StyleSheet } from '../src/runtime/css.ts';

describe('StyleSheet', () => {
  it('finds a property by the selector as written, without !important', () => {
    const sheet = new StyleSheet([
      '/* .c-red {color:#000} */ .c-red    {color:#F33 !important;border-color:#F33 !important;}\n' +
        '.a, .b  .c { Color : red; background:url("x;y.png") }',
    ]);
    assert.equal(sheet.get('.c-red', 'color'), '#F33');
    assert.equal(sheet.get('.c-red', 'BORDER-COLOR'), '#F33');
    assert.equal(sheet.get('.a', 'color'), 'red');
    assert.equal(sheet.get('.b .c', 'color'), 'red');
    assert.equal(sheet.get('.b', 'color'), undefined);
    assert.equal(sheet.get('.a', 'background'), 'url("x;y.png")');
    assert.equal(sheet.get('.missing', 'color'), undefined);
  });

  it('skips at-rules', () => {
    const sheet = new StyleSheet([
      '@font-face { font-family: X; src: url("a.ttf"); }\n' +
        '@media (min-width: 1px) { .x { color: blue; } }\n.y { color: green; }',
    ]);
    assert.equal(sheet.get('.x', 'color'), undefined);
    assert.equal(sheet.get('.y', 'color'), 'green');
  });

  it('applies the cascade: later texts override, !important beats plain', () => {
    const sheet = new StyleSheet([
      '.cm-mid {color:#CCC !important;} .f {color:#111}',
      '.cm-mid {color:#000} .f {color:#222 !important}',
      '.f {color:#333 !important}',
    ]);
    assert.equal(sheet.get('.cm-mid', 'color'), '#CCC');
    assert.equal(sheet.get('.f', 'color'), '#333');
  });
});
