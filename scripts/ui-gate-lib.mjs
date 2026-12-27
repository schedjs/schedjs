// Pure helpers for the UI wave gate (task:5625). No I/O, no browser — unit tested
// in scripts/ui-gate-lib.test.mjs.

export const WAVE_SHOT_THEMES = ['light', 'dark'];
export const WAVE_SHOT_WIDTHS = [375, 768, 1440];
/** Canonical React frame: light theme, desktop width (mirrors requirements:166 1280/375 frames). */
export const REACT_SHOT_THEME = 'light';
export const REACT_SHOT_WIDTH = 1280;

/** Repo-relative path of a Vue binding frame: docs/public/ui/<name>-<theme>-<width>.png */
export function shotPath(item, theme, width) {
  return `docs/public/ui/${item}-${theme}-${width}.png`;
}

/** Repo-relative path of the React binding frame: docs/public/ui/<name>-react.png */
export function reactShotPath(item) {
  return `docs/public/ui/${item}-react.png`;
}

/** The 35 deterministic artifacts of wave 1 (5 items: 6 Vue frames + 1 React frame each). */
export function expectedArtifacts(items) {
  const out = [];
  for (const item of [...items].sort()) {
    for (const theme of WAVE_SHOT_THEMES) {
      for (const width of WAVE_SHOT_WIDTHS) {
        out.push({ item, binding: 'vue', theme, width, file: shotPath(item, theme, width) });
      }
    }
    out.push({ item, binding: 'react', theme: REACT_SHOT_THEME, width: REACT_SHOT_WIDTH, file: reactShotPath(item) });
  }
  return out;
}

/** Items of docs/public/ui/r/registry.json, sorted. */
export function parseRegistryItems(registry) {
  const items = Array.isArray(registry?.items) ? registry.items : [];
  return items
    .map((entry) => entry?.name)
    .filter((name) => typeof name === 'string' && name.length > 0)
    .sort();
}

// --- colour math (WCAG 2.x contrast, translucent backgrounds composited) ---

/** Parse `rgb(r, g, b)` / `rgba(r, g, b, a)` (comma or space syntax, optional `/ a%`) → {r,g,b,a}. */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim().toLowerCase();
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const match = /^rgba?\(([^)]+)\)$/.exec(text);
  if (!match) return null;
  const [rgbPart = '', alphaPart = ''] = match[1].split('/').map((part) => part.trim());
  const channels = rgbPart
    .split(/[\s,]+/)
    .filter((part) => part.length > 0)
    .map((part) => (part.endsWith('%') ? (parseFloat(part) / 100) * 255 : parseFloat(part)));
  if (channels.length < 3 || channels.slice(0, 3).some((n) => Number.isNaN(n))) return null;
  const [r, g, b, legacyAlpha = 1] = channels;
  let alpha = legacyAlpha;
  if (alphaPart.length > 0) {
    alpha = alphaPart.endsWith('%') ? parseFloat(alphaPart) / 100 : parseFloat(alphaPart);
  }
  if (Number.isNaN(alpha)) alpha = 1;
  return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: Math.min(1, Math.max(0, alpha)) };
}

function clamp255(value) {
  return Math.min(255, Math.max(0, value));
}

/** Source-over composite: `fg` drawn over `bg` (both {r,g,b,a}). */
export function compositeOver(fg, bg) {
  const fa = fg.a ?? 1;
  const ba = bg.a ?? 1;
  const outA = fa + ba * (1 - fa);
  if (outA === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const channel = (key) => (fg[key] * fa + bg[key] * ba * (1 - fa)) / outA;
  return { r: channel('r'), g: channel('g'), b: channel('b'), a: outA };
}

/** Stack layers bottom→top into one opaque-ish color. */
export function compositeStack(layers) {
  let result = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of layers) {
    if (!layer) continue;
    result = compositeOver(layer, result);
  }
  return result;
}

export function relativeLuminance(color) {
  const toLinear = (channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = toLinear(color.r);
  const g = toLinear(color.g);
  const b = toLinear(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colors (alpha of fg composited over bg). */
export function contrastRatio(fg, bg) {
  const background = { r: bg.r, g: bg.g, b: bg.b, a: 1 };
  const foreground = compositeOver({ ...fg, a: fg.a ?? 1 }, background);
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

/** WCAG AA: 4.5 normal text, 3.0 large text (>=24px, or >=18.66px bold). */
export function requiredContrast({ fontSize, bold = false }) {
  const large = fontSize >= 24 || (bold && fontSize >= 18.66);
  return large ? 3 : 4.5;
}

/** Evaluate one text style sample against the background layer stack. */
export function evaluateContrast({ color, backgroundLayers, fontSize, bold = false }) {
  const bg = compositeStack(backgroundLayers);
  const ratio = contrastRatio(color, bg);
  const required = requiredContrast({ fontSize, bold });
  return { ratio: Math.round(ratio * 100) / 100, required, pass: ratio + 1e-9 >= required };
}

// --- manifest (docs/public/ui/manifest.json) ---

export function buildManifest(entries) {
  return {
    version: 1,
    count: entries.length,
    files: [...entries]
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((entry) => ({
        file: entry.file,
        item: entry.item,
        binding: entry.binding,
        theme: entry.theme,
        width: entry.width,
        sha256: entry.sha256 ?? null,
      })),
  };
}

/**
 * Verify a manifest against the expected artifact list.
 * `hashOf(relPath)` returns the sha256 hex of the file on disk or null when missing.
 */
export function verifyManifest(manifest, items, hashOf) {
  const errors = [];
  const expected = expectedArtifacts(items);
  if (!manifest || !Array.isArray(manifest.files)) {
    return ['manifest.json: missing or malformed (files[] expected)'];
  }
  const expectedFiles = expected.map((entry) => entry.file).sort();
  const actualFiles = manifest.files.map((entry) => entry.file).sort();
  if (manifest.count !== expected.length) errors.push(`manifest.json: count ${manifest.count} != ${expected.length}`);
  if (manifest.files.length !== expected.length) errors.push(`manifest.json: files ${manifest.files.length} != ${expected.length}`);
  for (const file of expectedFiles) {
    if (!actualFiles.includes(file)) errors.push(`manifest.json: missing entry ${file}`);
  }
  for (const file of actualFiles) {
    if (!expectedFiles.includes(file)) errors.push(`manifest.json: unexpected entry ${file}`);
  }
  for (const entry of manifest.files) {
    const actualHash = hashOf(entry.file);
    if (actualHash === null) {
      errors.push(`artifact missing: ${entry.file}`);
      continue;
    }
    if (!entry.sha256 || entry.sha256 !== actualHash) {
      errors.push(`sha256 mismatch: ${entry.file}`);
    }
  }
  return errors;
}

// --- docs-sync gate ---

/**
 * packages/registry/** or scripts/registry-bundle.mjs changed without any docs/**
 * change → fail (task:5625, plan:96 «docs-sync гейт»).
 */
export function checkDocsSync(changedFiles) {
  const registryChanged = changedFiles.filter(
    (file) => file.startsWith('packages/registry/') || file === 'scripts/registry-bundle.mjs',
  );
  const docsChanged = changedFiles.filter((file) => file.startsWith('docs/'));
  if (registryChanged.length === 0) return { ok: true, reason: 'registry untouched' };
  if (docsChanged.length > 0) return { ok: true, reason: `registry + docs changed (${docsChanged.length} docs files)` };
  return {
    ok: false,
    reason: `registry changed without docs/** diff: ${registryChanged.slice(0, 5).join(', ')}${registryChanged.length > 5 ? ' …' : ''}`,
  };
}

/** Manifest SHA for verifying installed files against record content (LF-normalized UTF-8). */
export function lfNormalize(text) {
  return String(text).replace(/\r\n/g, '\n');
}

export function median(values) {
  const sorted = [...values].filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
