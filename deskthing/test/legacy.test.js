import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argTerm, lowerMath, lowerUnits, parseCondition, lowerContainerQueries, markForShim, lowerCss, rootRule } from '../legacy.mjs';

test('min/max/clamp of plain lengths become per-container variables', () => {
  const fns = [];
  const out = lowerMath('a{font-size:min(calc(var(--tf, .6) * 100cqh), 30cqw);width:clamp(84px,78cqh,142px)}', fns);
  assert.deepEqual(fns, ['clamp(84px,78cqh,142px)', 'min(@tf=.6*100cqh,30cqw)']);
  assert.equal(out, 'a{font-size:var(--tpf1, calc(var(--tf, .6) * 100cqh));width:var(--tpf0, 78cqh)}');
  // the same function twice is listed once
  lowerMath('b{height:clamp(84px,78cqh,142px)}', fns);
  assert.equal(fns.length, 2);
});

test('anything else falls back to the preferred or first value; minmax() stays', () => {
  const fns = [];
  assert.equal(lowerMath('a{padding-left:max(14px, env(safe-area-inset-left))}', fns), 'a{padding-left:14px}');
  assert.equal(lowerMath('a{grid-template-columns:repeat(3,minmax(0,1fr))}', fns), 'a{grid-template-columns:repeat(3,minmax(0,1fr))}');
  assert.equal(lowerMath('a{width:min(100%, 40px)}', fns), 'a{width:100%}');
  assert.equal(lowerMath('a{border-radius:min(var(--r), 12px)}', fns), 'a{border-radius:var(--r)}');
  assert.deepEqual(fns, []); // px-only or unparseable arguments need no shim work
});

test('argument terms', () => {
  assert.equal(argTerm('12cqh'), '12cqh');
  assert.equal(argTerm('3cqi'), '3cqw');
  assert.equal(argTerm('calc(var(--tf) * 100cqh)'), '@tf=*100cqh');
  assert.equal(argTerm('2cqmin * var(--k, 1.5)'), '@k=1.5*2cqmin');
  assert.equal(argTerm('50%'), null);
  assert.equal(argTerm('calc(10px + 2cqh)'), null);
});

test('container units become variables', () => {
  assert.equal(lowerUnits('a{font-size:2.5cqh;margin:-1cqw .5cqmin}'),
    'a{font-size:calc(2.5 * var(--cqh));margin:calc(-1 * var(--cqw)) calc(.5 * var(--cqmin))}');
  assert.equal(lowerUnits('a{width:3cqi}'), 'a{width:calc(3 * var(--cqw))}');
});

test('container query conditions', () => {
  assert.equal(parseCondition(' (max-width: 260px) '), 'w<=260');
  assert.equal(parseCondition('(min-height: 230px) and (min-width: 420px)'), 'h>=230&w>=420');
  assert.equal(parseCondition('(orientation: landscape)'), null);
});

test('@container blocks become scoped rules', () => {
  const { css, conds } = lowerContainerQueries('.x{a:1}@container (max-width: 260px) { .a, .b > i { display:none } .c{d:2} }.y{b:2}');
  assert.deepEqual(conds, ['w<=260']);
  assert.equal(css, '.x{a:1}[data-cq~="c0"] .a, [data-cq~="c0"] .b > i{ display:none }[data-cq~="c0"] .c{d:2}.y{b:2}');
  // an unsupported query is dropped, as the old browser would
  assert.equal(lowerContainerQueries('@container (orientation: portrait) { .a{b:1} }.z{c:1}').css, '.z{c:1}');
});

test('containers and gaps are marked for the shim', () => {
  assert.equal(markForShim('.w{container-type:size}'), '.w{container-type:size;--tp-container:size;contain:size layout}');
  assert.equal(markForShim('.wc{container-type: inline-size}'), '.wc{container-type: inline-size;--tp-container:inline-size}');
  assert.equal(markForShim('.r{display:flex;gap:8px}'), '.r{display:flex;gap:8px;--tp-gap:1}');
  assert.equal(markForShim('.g{grid-gap:8px;--row-gap:2px}'), '.g{grid-gap:8px;--row-gap:2px}');
});

test('the root rule lists conditions and functions', () => {
  const conds = [], fns = [];
  lowerCss('@container (max-height: 80px){.a{font-size:min(10cqh,12cqw)}}', conds, fns);
  const root = rootRule(conds, fns);
  assert.ok(root.includes('--tp-cq:"c0:h<=80"'));
  assert.ok(root.includes('--tp-fn:"min(10cqh,12cqw)"'));
  assert.ok(root.includes('--cqh:1vh'));
});
