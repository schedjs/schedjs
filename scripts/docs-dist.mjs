// docs/dist — реальный артефакт собранного сайта.
// nuxi generate (Docus) пишет сайт в .output/public и дополнительно создаёт
// docs/dist как СИМЛИНК на него — а симлинк выглядит как «пустой каталог»
// при проверках по размеру (du -sb → 0) и не попадает в git-деливер.
// Этот шаг заменяет симлинк реальной копией — docs/dist становится настоящим
// каталогом с файлами, который коммитится. Запускать из docs/ ПОСЛЕ generate.
import { rmSync, cpSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Paths resolve against docs/ so the script works from any cwd (repo root or docs/).
const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const p = (...parts) => join(DOCS, ...parts);

rmSync(p('dist'), { recursive: true, force: true });
cpSync(p('.output', 'public'), p('dist'), { recursive: true });
console.log('docs/dist: real directory created from .output/public');

// GitHub Pages project site lives under /schedjs/ (repo schedjs/schedjs).
// Docus/Nuxt emit two root-absolute URLs that ignore app.baseURL:
//   1) index.html meta-refresh home redirect (`url=/docs/introduction`)
//   2) `<link rel="icon" href="/favicon.ico">` on every page
// Without the base they hit the org root → 404 (redirect loop / broken icon).
const BASE = '/schedjs/';

// 1) redirect pages → first docs page (`/` and `/docs` routeRules both emit
//    meta-refresh with a base-less `url=/docs/…`; `/docs/` needs an index.html
//    or GitHub Pages answers 404 on the trailing-slash URL)
for (const f of [p('dist', 'index.html'), p('dist', 'docs.html')]) {
  const html = readFileSync(f, 'utf8');
  writeFileSync(f, html.replace('url=/docs/', `url=${BASE}docs/`));
}
const docsRedirect = readFileSync(p('dist', 'docs.html'), 'utf8');
mkdirSync(p('dist', 'docs'), { recursive: true });
writeFileSync(p('dist', 'docs', 'index.html'), docsRedirect);

// 2) favicon link on every html page
function walk(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (ent.name.endsWith('.html') && !ent.name.startsWith('_')) {
      const html = readFileSync(p, 'utf8');
      if (html.includes('href="/favicon.ico"')) {
        writeFileSync(p, html.split('href="/favicon.ico"').join(`href="${BASE}favicon.ico"`));
      }
    }
  }
}
walk(p('dist'));
console.log(`baseURL fixes applied (redirect → ${BASE}docs/…, favicon → ${BASE}favicon.ico)`);
