// The Car Thing's browser is Chromium 69 (2018), built without Intl. The panel is written for a current WebView, so
// the DeskThing package carries a copy lowered for that browser:
//
//   JavaScript   esbuild, target chrome69 (?. ?? numeric separators and the like); the few newer built-ins it
//                calls are polyfilled by the bridge's shim.
//   CSS          esbuild for what it can lower (nesting, inset, …), then lowerCss() below for what it cannot:
//                  container units  12cqh → calc(12 * var(--cqh)); the shim sets the variables for each container's
//                                   children from its measured size (and :root gets the viewport as the default)
//                  @container       its rules are scoped to [data-cq~="cN"] and the conditions are listed in
//                                   --tp-cq on :root; the shim marks each container with the conditions it meets
//                  container-type   also sets --tp-container (its type), so the shim can find the containers
//                  gap              also sets --tp-gap; the shim turns gaps in flex boxes into margins
//                  clamp() min() max()   of plain lengths: var(--tpfN), which the shim computes per container from
//                                   the list in --tp-fn; anything else: the preferred (clamp) or first value
import fs from 'node:fs';
import path from 'node:path';

const UNITS = { cqw: 'cqw', cqh: 'cqh', cqi: 'cqw', cqb: 'cqh', cqmin: 'cqmin', cqmax: 'cqmax' };

/** Splits a function's argument list at top-level commas. */
function splitArgs(s) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  out.push(s.slice(start).trim());
  return out;
}

/**
 * One argument of min() / max() / clamp() as the shim's term: "12cqh", "40px", "@tf=.6*100cqh" (times var(--tf, .6)).
 * Null when it is anything else (%, env(), a sum, …).
 */
export function argTerm(arg) {
  let a = arg.trim();
  const inner = /^calc\((.*)\)$/s.exec(a);
  if (inner) a = inner[1].trim();
  const unit = '(-?(?:\\d+\\.?\\d*|\\.\\d+))(cqw|cqh|cqi|cqb|cqmin|cqmax|px|vw|vh)';
  const v = 'var\\(--([\\w-]+)\\s*(?:,\\s*(-?(?:\\d+\\.?\\d*|\\.\\d+)))?\\)';
  let m = new RegExp(`^${unit}$`).exec(a);
  if (m) return `${m[1]}${m[2].replace('cqi', 'cqw').replace('cqb', 'cqh')}`;
  m = new RegExp(`^${v}\\s*\\*\\s*${unit}$`).exec(a) || new RegExp(`^${unit}\\s*\\*\\s*${v}$`).exec(a);
  if (!m) return null;
  const [name, dflt, n, u] = /^var/.test(a) ? [m[1], m[2], m[3], m[4]] : [m[3], m[4], m[1], m[2]];
  return `@${name}=${dflt ?? ''}*${n}${u.replace('cqi', 'cqw').replace('cqb', 'cqh')}`;
}

/**
 * Lowers clamp() / min() / max(), innermost first (minmax() is left alone). When every argument is a plain length
 * in container, viewport or px units, it becomes var(--tpfN, fallback) and "op(term,…)" is added to `fns`: the
 * shim computes it for each container. Otherwise, and as the fallback, it is the preferred (clamp) or first value.
 */
export function lowerMath(css, fns = []) {
  const re = /(^|[^a-zA-Z0-9-])(clamp|min|max)\(/g;
  for (;;) {
    re.lastIndex = 0;
    let m, found = null;
    while ((m = re.exec(css))) found = m; // the last opening is innermost or after all others
    if (!found) return css;
    const open = found.index + found[1].length + found[2].length; // index of "("
    let depth = 0, close = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '(') depth++;
      else if (css[i] === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) return css;
    const args = splitArgs(css.slice(open + 1, close));
    const pick = found[2] === 'clamp' ? args[1] ?? args[0] : args[0];
    let value = /^[\d.]+[a-z%]*$|^var\(/.test(pick) ? pick : `calc(${pick.replace(/^calc\((.*)\)$/s, '$1')})`;
    const terms = args.map(argTerm);
    if (terms.every(Boolean) && terms.some((t) => /cq|vw|vh|@/.test(t))) {
      const fn = `${found[2]}(${terms.join(',')})`;
      let id = fns.indexOf(fn);
      if (id < 0) id = fns.push(fn) - 1;
      value = `var(--tpf${id}, ${value})`;
    }
    css = css.slice(0, open - found[2].length) + value + css.slice(close + 1);
  }
}

/** 12cqh → calc(12 * var(--cqh)). */
export function lowerUnits(css) {
  return css.replace(/(-?(?:\d+\.?\d*|\.\d+))(cqmin|cqmax|cqw|cqh|cqi|cqb)\b/g, (_, n, u) => `calc(${n} * var(--${UNITS[u]}))`);
}

/** "(max-width: 260px) and (min-height: 20px)" → "w<=260&h>=20", or null when it is not that simple. */
export function parseCondition(prelude) {
  const parts = prelude.trim().split(/\s+and\s+/i);
  const out = [];
  for (const p of parts) {
    const m = /^\(\s*(min|max)-(width|height|inline-size|block-size)\s*:\s*([\d.]+)px\s*\)$/i.exec(p.trim());
    if (!m) return null;
    const axis = /width|inline/i.test(m[2]) ? 'w' : 'h';
    out.push(`${axis}${m[1].toLowerCase() === 'min' ? '>=' : '<='}${m[3]}`);
  }
  return out.join('&');
}

/** Finds the end of the block whose "{" is at `open`. */
function blockEnd(css, open) {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return i;
  }
  return css.length;
}

/** Prefixes every selector of the rules in `body` (no nested at-rules expected) with `scope`. */
function scopeRules(body, scope) {
  let out = '', i = 0;
  while (i < body.length) {
    const open = body.indexOf('{', i);
    if (open < 0) break;
    const end = blockEnd(body, open);
    const selectors = body.slice(i, open).trim();
    if (selectors.startsWith('@')) out += body.slice(i, end + 1); // leave anything unexpected as it was
    else out += splitArgs(selectors).map((s) => `${scope} ${s}`).join(', ') + body.slice(open, end + 1);
    i = end + 1;
  }
  return out;
}

/** Turns each @container block into rules scoped to [data-cq~="cN"]; returns the CSS and the condition list. */
export function lowerContainerQueries(css, conds = []) {
  let out = '', i = 0;
  for (;;) {
    const at = css.indexOf('@container', i);
    if (at < 0) { out += css.slice(i); break; }
    const open = css.indexOf('{', at);
    const end = blockEnd(css, open);
    out += css.slice(i, at);
    const cond = parseCondition(css.slice(at + '@container'.length, open));
    if (cond) {
      let id = conds.indexOf(cond);
      if (id < 0) id = conds.push(cond) - 1;
      out += scopeRules(css.slice(open + 1, end), `[data-cq~="c${id}"]`);
    } // an unsupported condition is dropped, as Chromium 69 would
    i = end + 1;
  }
  return { css: out, conds };
}

/** Marks containers and gaps for the shim. */
export function markForShim(css) {
  return css
    // a size container also gets the size containment the real thing implies, so its content cannot grow it
    .replace(/container-type\s*:\s*(size|inline-size)/g, (m, t) => `${m};--tp-container:${t}${t === 'size' ? ';contain:size layout' : ''}`)
    .replace(/(^|[;{\s])((?:row-|column-)?gap)\s*:\s*([^;}]+)/g, (m) => `${m};--tp-gap:1`);
}

/** Everything lowerCss does after esbuild. `conds` is shared across the panel's style sheets. */
export function lowerCss(css, conds = [], fns = []) {
  const q = lowerContainerQueries(css, conds);
  return lowerUnits(lowerMath(markForShim(q.css), fns));
}

/** The :root rule that goes at the end of the last style sheet: the viewport as the default container. */
export function rootRule(conds, fns = []) {
  return `\n:root{--cqw:1vw;--cqh:1vh;--cqmin:1vmin;--cqmax:1vmax;--tp-cq:"${conds.map((c, i) => `c${i}:${c}`).join(' ')}";--tp-fn:"${fns.join(' ')}"}\n`;
}

/**
 * Copies `src` (the panel) to `out` with its JavaScript and CSS lowered for Chromium 69. esbuild is loaded on demand,
 * so nothing else in the package needs it.
 */
export async function buildLegacyPanel(src, out) {
  const esbuild = await import('esbuild');
  fs.rmSync(out, { recursive: true, force: true });
  const conds = [], fns = [];
  const cssFiles = [];
  const walk = async (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const from = path.join(dir, name);
      const to = path.join(out, path.relative(src, from));
      if (fs.statSync(from).isDirectory()) { await walk(from); continue; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const text = /\.(js|css)$/.test(name) ? fs.readFileSync(from, 'utf8') : null;
      if (name.endsWith('.js')) {
        const r = await esbuild.transform(text, { loader: 'js', format: 'esm', target: 'chrome69', charset: 'utf8', sourcefile: name });
        fs.writeFileSync(to, r.code);
      } else if (name.endsWith('.css')) {
        const r = await esbuild.transform(text, { loader: 'css', target: 'chrome69', charset: 'utf8', sourcefile: name });
        fs.writeFileSync(to, lowerCss(r.code, conds, fns));
        cssFiles.push(to);
      } else fs.copyFileSync(from, to);
    }
  };
  await walk(src);
  const main = cssFiles.find((f) => path.basename(f) === 'style.css') || cssFiles[cssFiles.length - 1];
  if (main) fs.appendFileSync(main, rootRule(conds, fns));
  return { conds, fns };
}
