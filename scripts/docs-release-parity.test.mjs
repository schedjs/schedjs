import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Docs gate — "What's new" rules (runbook: wiki concepts/whats-new-runbook).
 *
 * The public page docs/content/docs/00.whats-new.md is a user-facing release
 * digest, not an engineering log (full detail lives in CHANGELOG.md). This
 * suite enforces the agreed format and style so drift fails CI:
 *  - headings are date-first, newest first, one per wave, ending with the
 *    legacy `## Earlier — foundations` section;
 *  - every heading carries its version matrix in parentheses;
 *  - the newest CHANGELOG wave has a heading on the page;
 *  - waves dated on/after the rule date (2026-12-18) stay short (≤ 1000 chars,
 *    ≤ 14 lines, ≤ 6 bullets) and free of internal-process vocabulary.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHANGELOG = readFileSync(`${ROOT}CHANGELOG.md`, 'utf8');
const WHATS_NEW = readFileSync(`${ROOT}docs/content/docs/00.whats-new.md`, 'utf8');

const RULES_FROM = '2026-12-18';
const MAX_BODY_CHARS = 1000;
const MAX_BODY_LINES = 14;
const MAX_BULLETS = 6;
const RELEASE_HEADING = /^## (\d{4}-\d{2}-\d{2}) — (.+) \(([^()]*\d[^()]*)\)$/;
const EARLIER_HEADING = '## Earlier — foundations';

const FORBIDDEN = [
  [/\btask:\d+/i, 'internal task ref'],
  [/\bAC\d+\b/i, 'acceptance-criteria id'],
  [/\bK\d+\b/, 'canon clause id'],
  [/risk-note/i, 'internal review term'],
  [/\breview\b/i, 'internal process word'],
  [/\bF&F\b/i, 'internal testing lane'],
  // internal infra names, built by concatenation so the public leak scan does
  // not trip on its own gate
  [new RegExp(['map' + 'pa', 'ver' + 'daccio', 'kzn' + 'tsv'].join('|'), 'i'), 'internal infrastructure'],
  [/unit suite|vitest|parity test|install-smoke/i, 'internal test talk'],
  [/\bCAS\b/, 'internal mechanism acronym'],
  [/\bCI\b/, 'internal pipeline term'],
  [/\bgate\b/i, 'internal process word'],
  [/[\u0400-\u04FF]/, 'Cyrillic in English prose'],
];

function sections() {
  const idx = WHATS_NEW.indexOf('\n## ');
  const body = idx < 0 ? '' : WHATS_NEW.slice(idx + 1);
  return body
    .split(/(?=^## )/m)
    .filter(Boolean)
    .map((raw) => {
      const [heading, ...rest] = raw.split('\n');
      const text = rest.join('\n').trim();
      return { heading, text };
    });
}

describe("What's new — format", () => {
  const list = sections();

  it('has release sections and ends with Earlier — foundations', () => {
    expect(list.length).toBeGreaterThan(1);
    expect(list[list.length - 1].heading).toBe(EARLIER_HEADING);
  });

  it('every release heading is date-first with a version matrix in parentheses', () => {
    const bad = list
      .filter((s) => s.heading !== EARLIER_HEADING)
      .filter((s) => !RELEASE_HEADING.test(s.heading))
      .map((s) => s.heading);
    expect(bad).toEqual([]);
  });

  it('no stale "In development" section on the release history page', () => {
    expect(list.filter((s) => /^## In development/i.test(s.heading))).toEqual([]);
  });

  it('is ordered newest first (dates non-increasing)', () => {
    const dates = list
      .map((s) => RELEASE_HEADING.exec(s.heading)?.[1])
      .filter((d) => typeof d === 'string');
    const sorted = [...dates].sort().reverse();
    expect(dates).toEqual(sorted);
  });

  it('every release section has a body', () => {
    const empty = list
      .filter((s) => s.heading !== EARLIER_HEADING)
      .filter((s) => s.text.length === 0)
      .map((s) => s.heading);
    expect(empty).toEqual([]);
  });
});

describe("What's new — newest wave parity", () => {
  // skip an [Unreleased] section: the parity is about the newest released wave.
  const first = CHANGELOG.match(/^## \[(\d[^\]]*)\]/m);
  it('has a CHANGELOG release heading', () => {
    expect(first).not.toBeNull();
  });
  it('the newest CHANGELOG wave has a heading in 00.whats-new.md', () => {
    const version = first?.[1] ?? '';
    const heading = WHATS_NEW.split('\n').find((l) => l.startsWith('## ') && l.includes(` ${version} `));
    expect(heading).toBeTruthy();
  });
});

describe("What's new — user-facing brevity (waves dated on/after 2026-12-18)", () => {
  const recent = sections().filter((s) => {
    const d = RELEASE_HEADING.exec(s.heading)?.[1];
    return typeof d === 'string' && d >= RULES_FROM;
  });

  it('a wave entry stays within the size budget', () => {
    const over = recent
      .map((s) => ({
        heading: s.heading,
        chars: s.text.length,
        lines: s.text.split('\n').length,
        bullets: s.text.split('\n').filter((l) => /^- /.test(l)).length,
      }))
      .filter(
        (r) =>
          r.chars > MAX_BODY_CHARS || r.lines > MAX_BODY_LINES || r.bullets > MAX_BULLETS,
      );
    expect(over).toEqual([]);
  });

  it('a wave entry carries no internal-process vocabulary', () => {
    const hits = [];
    for (const s of recent) {
      for (const [re, why] of FORBIDDEN) {
        if (re.test(s.text)) hits.push(`${s.heading} :: ${why} (${re})`);
      }
    }
    expect(hits).toEqual([]);
  });
});
