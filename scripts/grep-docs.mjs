// grep-docs.mjs — public-surface docs gate (task:6085, requirements:271 AC1).
// Verifies that the outgoing-webhooks public names are documented in
// docs/content/docs/ and that the main page exists. Run from anywhere:
//
//   node scripts/grep-docs.mjs
//
// Exit 1 with the missing names, or exit 0 with the hit counts.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DOCS = join(ROOT, 'docs', 'content', 'docs');
const MAIN_PAGE = join(DOCS, '04.outbound-webhooks.md');

/** Public names that must appear somewhere in docs/content/docs/. */
export const REQUIRED_NAMES = [
  'outbound_subscriptions',
  'outbound_events',
  'outbound_deliveries',
  '/outbound/',
  'subscriptions[]',
  'webhook-signature',
  'allowPrivate',
  'rotate',
  'X-Sched-Signature-256',
  'run.started',
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.orphaned',
  'run.retry.scheduled',
  'schedule.missed',
  'schedule.overlap-skipped',
  'sync.failed',
  'queue.paused',
  'queue.resumed',
  'subscription.disabled',
  'whsec_',
  'resubmit',
  'discard',
  'pruneOutbound',
];

/** Sections the main page must cover (requirements:271 AC1). */
export const REQUIRED_TOPICS = [
  '## Event types',
  '## Signature verification',
  'Secret rotation',
  '## Delivery statuses',
  '## Retries',
  '## DLQ',
  '## SSRF guard and `allowPrivate`',
  '## Limits and retention',
  '## Declarative subscriptions',
  '## Alerts',
  '## Transient events',
];

function walk(dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else if (ent.name.endsWith('.md')) out.push(p);
  }
  return out;
}

if (!existsSync(MAIN_PAGE) || !statSync(MAIN_PAGE).isFile()) {
  console.error('grep-docs: missing page docs/content/docs/04.outbound-webhooks.md');
  process.exit(1);
}

const files = walk(DOCS);
const corpus = files.map((f) => readFileSync(f, 'utf8')).join('\n');
const main = readFileSync(MAIN_PAGE, 'utf8');

const missing = REQUIRED_NAMES.filter((name) => !corpus.includes(name));
const missingTopics = REQUIRED_TOPICS.filter((topic) => !main.includes(topic));

if (missing.length > 0 || missingTopics.length > 0) {
  if (missing.length > 0) {
    console.error(`grep-docs: ${missing.length} public name(s) not documented in docs/content/docs/:`);
    for (const name of missing) console.error(`  - ${name}`);
  }
  if (missingTopics.length > 0) {
    console.error(`grep-docs: 04.outbound-webhooks.md misses ${missingTopics.length} section(s):`);
    for (const topic of missingTopics) console.error(`  - ${topic}`);
  }
  process.exit(1);
}

console.log(
  `grep-docs: ok — ${REQUIRED_NAMES.length} public names in ${files.length} pages, ${REQUIRED_TOPICS.length} sections on 04.outbound-webhooks.md`,
);
