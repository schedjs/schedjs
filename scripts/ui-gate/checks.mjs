// In-page checks executed through CDP: axe-core (wcag2a+wcag2aa) and our own
// contrast sampler (computed styles; translucent backgrounds are composited in
// node by evaluateContrast from ui-gate-lib.mjs).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { evaluateContrast, parseColor } from '../ui-gate-lib.mjs';

const require = createRequire(import.meta.url);
let axeSource = null;
function loadAxe() {
  if (axeSource === null) axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  return axeSource;
}

export async function axeViolations(page, rootSelector = '#item') {
  const source = loadAxe();
  await page.eval(source);
  if (!(await page.eval(`typeof window.axe === 'object' && typeof window.axe.run === 'function'`))) {
    throw new Error('axe-core did not attach to window');
  }
  const result = await page.eval(
    `(async () => {
      const root = document.querySelector(${JSON.stringify(rootSelector)}) ?? document.body;
      const res = await window.axe.run(root, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
        resultTypes: ['violations'],
      });
      return res.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target, html: n.html.slice(0, 200) })),
        count: v.nodes.length,
      }));
    })()`,
    { awaitPromise: true },
  );
  return result ?? [];
}

const contrastSampler = (rootSelector) => `(() => {
  const root = document.querySelector(${JSON.stringify(rootSelector)}) ?? document.body;
  const samples = [];
  const isHidden = (el) => {
    // aria-hidden hides from assistive tech, not from sighted users: those
    // glyphs still need contrast, so only CSS visibility counts here.
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true;
    }
    const rect = el.getBoundingClientRect();
    return rect.width === 0 || rect.height === 0;
  };
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    return tag + (cls ? '.' + cls : '');
  };
  const layersOf = (el) => {
    const stack = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      const parsed = bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
      if (parsed) stack.push(bg);
      if (node === document.documentElement) break;
    }
    // bottom -> top (outermost ancestor first); canvas fallback happens in node
    return stack.reverse();
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
    const text = (textNode.textContent || '').trim();
    if (!text) continue;
    const el = textNode.parentElement;
    if (!el || seen.has(el)) continue;
    if (['script', 'style', 'noscript'].includes(el.tagName.toLowerCase())) continue;
    if (isHidden(el)) continue;
    seen.add(el);
    const style = getComputedStyle(el);
    const fontSize = parseFloat(style.fontSize);
    const weight = Number(style.fontWeight) || 400;
    samples.push({
      target: describe(el),
      text: text.slice(0, 60),
      color: style.color,
      fontSize,
      bold: weight >= 700 || String(style.fontWeight) === 'bold',
      backgrounds: layersOf(el),
    });
  }
  return samples;
})()`;

export async function contrastViolations(page, rootSelector = '#item') {
  const samples = await page.eval(contrastSampler(rootSelector));
  const violations = [];
  let checked = 0;
  for (const sample of samples ?? []) {
    const color = parseColor(sample.color);
    if (!color) continue;
    // Evaluate parser-side: the canvas defaults to white when no layer is opaque.
    const layers = (sample.backgrounds ?? []).map((bg) => parseColor(bg)).filter(Boolean);
    if (!layers.some((layer) => layer.a >= 1)) layers.push({ r: 255, g: 255, b: 255, a: 1 });
    checked += 1;
    const verdict = evaluateContrast({
      color,
      backgroundLayers: layers,
      fontSize: sample.fontSize,
      bold: sample.bold,
    });
    if (!verdict.pass) {
      violations.push({
        target: sample.target,
        text: sample.text,
        ratio: verdict.ratio,
        required: verdict.required,
        color: sample.color,
        backgrounds: sample.backgrounds,
      });
    }
  }
  return { checked, violations };
}
