// Install-smoke gate (task:5625): clean React (shadcn >=4.24) and Vue
// (shadcn-vue) projects install the registry items by direct URL and through
// the @sched / @sched-vue namespaces against a local static server, then pass
// tsc/vue-tsc + vite build. The installed file must equal files[].content
// (sha256, UTF-8 LF) and @ui-sdk/core must resolve to a single copy.
//
// Dependencies come from the configured npm registry (read from ~/.npmrc, or
// UI_GATE_UPSTREAM) through a local proxy: it forwards everything, except
// @schedjs/ui-headless@1.0.0 which is served from a local `npm pack` of
// packages/ui-headless (the package is published later, task:5631).
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { lfNormalize } from '../ui-gate-lib.mjs';

const LOCAL_PKG = '@schedjs/ui-headless';
const MIRROR_HOST = process.env.UI_GATE_MIRROR_HOST ?? '';

function readNpmrc() {
  const file = join(homedir(), '.npmrc');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

// Upstream npm registry (host only) from ~/.npmrc (Yarn/npm registry line) or env.
function readUpstreamHost() {
  if (process.env.UI_GATE_UPSTREAM) return process.env.UI_GATE_UPSTREAM;
  const match = /^\s*registry\s*=\s*"?(https?:\/\/[^/"\s]+)/m.exec(readNpmrc());
  return match ? match[1].replace(/^https?:\/\//, '') : 'registry.npmjs.org';
}

function readUpstreamToken() {
  const host = readUpstreamHost();
  const text = readNpmrc();
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`//${escaped}/:_authToken=(.+)`).exec(text);
  if (match) return match[1].trim();
  return process.env.NPM_TOKEN ?? '';
}

function run(command, args, { cwd, env, timeoutMs = 300000 } = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      command,
      args,
      { cwd, env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, shell: process.platform === 'win32' },
      (error, stdout, stderr) => {
        resolvePromise({ code: error?.code ?? 0, ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error });
      },
    );
  });
}

export function packHeadless(repoRoot, workDir) {
  const pkgDir = join(repoRoot, 'packages/ui-headless');
  if (!existsSync(join(pkgDir, 'dist'))) throw new Error('packages/ui-headless/dist missing — build packages first');
  const res = spawnSync('npm', ['pack', pkgDir, '--pack-destination', workDir, '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) throw new Error(`npm pack failed: ${res.stderr || res.stdout}`);
  const info = JSON.parse(res.stdout)[0];
  const tarball = join(workDir, info.filename);
  const buf = readFileSync(tarball);
  return {
    name: info.name,
    version: info.version,
    tarball,
    shasum: createHash('sha1').update(buf).digest('hex'),
    integrity: `sha512-${createHash('sha512').update(buf).digest('base64')}`,
    packageJson: JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')),
  };
}

export async function startGateServer({ repoRoot, packed }) {
  const UPSTREAM = readUpstreamHost();
  const token = readUpstreamToken();
  const recordsDir = join(repoRoot, 'docs/public/ui/r');
  const mime = { '.json': 'application/json; charset=utf-8', '.tgz': 'application/octet-stream' };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const base = `http://127.0.0.1:${server.address().port}`;

    // 0) shadcn CLI icon map: the CLI fetches <base>/icons/index.json whenever
    // an item imports icons; REGISTRY_URL points the CLI at this server and
    // lucide needs no remapping, so an empty map is enough.
    if (pathname === '/r/icons/index.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{}');
      return;
    }

    // 1) registry records (static server contract)
    if (pathname.startsWith('/r/')) {
      const rel = pathname.slice('/r/'.length);
      const file = join(recordsDir, rel);
      if (!file.startsWith(recordsDir) || !existsSync(file) || !statSync(file).isFile()) {
        // Not a sched record: mirror the upstream base registry (colors/* etc).
        if (!MIRROR_HOST) {
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('record not found');
          return;
        }
        const mirror = httpsRequest({ host: MIRROR_HOST, path: `/r/${rel}`, method: 'GET' }, (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 404, upstreamRes.headers);
          upstreamRes.pipe(res);
        });
        mirror.on('error', () => {
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('record not found');
        });
        mirror.end();
        return;
      }
      res.writeHead(200, { 'content-type': mime['.json'], 'access-control-allow-origin': '*' });
      res.end(readFileSync(file));
      return;
    }

    // 2) local @schedjs/ui-headless tarball
    if (pathname === '/-/schedjs-ui-headless.tgz') {
      res.writeHead(200, { 'content-type': mime['.tgz'] });
      res.end(readFileSync(packed.tarball));
      return;
    }

    // 3) local @schedjs/ui-headless packument
    const decoded = pathname.replace(/^\//, '');
    if (decoded === packed.name || decoded === packed.name.replace('/', '%2f')) {
      const pkg = packed.packageJson;
      const version = {
        name: pkg.name,
        version: pkg.version,
        dist: { tarball: `${base}/-/schedjs-ui-headless.tgz`, shasum: packed.shasum, integrity: packed.integrity },
        dependencies: pkg.dependencies ?? {},
        peerDependencies: pkg.peerDependencies,
        os: pkg.os,
        cpu: pkg.cpu,
        engines: pkg.engines,
        bin: pkg.bin,
      };
      const packument = {
        name: pkg.name,
        'dist-tags': { latest: pkg.version },
        versions: { [pkg.version]: version },
        license: pkg.license,
        description: pkg.description,
      };
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(packument));
      return;
    }

    // 4) proxy everything else to the upstream npm registry
    const headers = { ...req.headers, host: UPSTREAM };
    if (token) headers.authorization = `Bearer ${token}`;
    const upstreamReq = httpsRequest(
      { host: UPSTREAM, path: req.url, method: req.method, headers },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', (error) => {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`upstream error: ${error.message}`);
    });
    req.pipe(upstreamReq);
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((done) => server.close(done));
    },
  };
}

function writeProject(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function reactProject(items, registries) {
  const components = JSON.stringify(
    {
      $schema: 'https://ui.shadcn.com/schema.json',
      style: 'shadcn',
      // rsc: true keeps the CLI from stripping the provenance header that sits
      // above the `"use client"` directive (its rsc:false transform eats it).
      rsc: true,
      tsx: true,
      tailwind: { config: '', css: 'src/index.css', baseColor: 'neutral', cssVariables: true, prefix: '' },
      iconLibrary: 'lucide',
      aliases: { components: '@/components', utils: '@/lib/utils', ui: '@/components/ui', lib: '@/lib', hooks: '@/hooks' },
      registries,
    },
    null,
    2,
  );
  return {
    'components.json': components,
    'package.json': JSON.stringify(
      {
        name: 'ui-gate-smoke-react',
        private: true,
        type: 'module',
        packageManager: 'npm@11.6.0',
        scripts: { build: 'tsc --noEmit && vite build', typecheck: 'tsc --noEmit' },
        dependencies: {
          '@ui-sdk/core': '0.1.0-beta.25',
          '@ui-sdk/react': '0.1.0-beta.25',
          react: '19.2.3',
          'react-dom': '19.2.3',
        },
        devDependencies: {
          '@tailwindcss/vite': '^4',
          '@types/react': '19.2.10',
          '@types/react-dom': '19.2.2',
          '@vitejs/plugin-react': '^6',
          tailwindcss: '^4',
          typescript: '5.9.3',
          vite: '^8',
        },
      },
      null,
      2,
    ),
    'index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          paths: { '@/*': ['./src/*'] },
          baseUrl: '.',
          types: ['vite/client'],
        },
        include: ['src'],
      },
      null,
      2,
    ),
    'vite.config.ts':
      "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport tailwindcss from '@tailwindcss/vite';\nimport { fileURLToPath } from 'node:url';\n\nexport default defineConfig({\n  plugins: [react(), tailwindcss()],\n  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },\n});\n",
    'src/index.css': '@import "tailwindcss";\n',
    'src/main.tsx': "import { createRoot } from 'react-dom/client';\nimport './index.css';\nimport App from './App';\n\ncreateRoot(document.getElementById('root')!).render(<App />);\n",
    'src/App.tsx': reactApp(items),
    'src/lib/utils.ts': "export function cn(...inputs: Array<string | false | null | undefined>): string {\n  return inputs.filter(Boolean).join(' ');\n}\n",
  };
}

function reactApp(items) {
  const imports = items.map((name) => `import { ${pascal(name)} } from '@/components/ui/${name}';`).join('\n');
  const uses = items.map((name) => `  ${pascal(name)},`).join('\n');
  return `${imports}\n\nconst components = [\n${uses}\n];\n\nexport default function App() {\n  return <main>{components.length} registry item(s) installed</main>;\n}\n`;
}

function vueProject(items, registries) {
  const components = JSON.stringify(
    {
      $schema: 'https://shadcn-vue.com/schema.json',
      style: 'new-york',
      typescript: true,
      tailwind: { config: '', css: 'src/index.css', baseColor: 'neutral', cssVariables: true },
      aliases: {
        components: '@/components',
        composables: '@/composables',
        utils: '@/lib/utils',
        ui: '@/components/ui',
        lib: '@/lib',
      },
      iconLibrary: 'lucide',
      registries,
    },
    null,
    2,
  );
  return {
    'components.json': components,
    'package.json': JSON.stringify(
      {
        name: 'ui-gate-smoke-vue',
        private: true,
        type: 'module',
        packageManager: 'npm@11.6.0',
        scripts: { build: 'vue-tsc --noEmit && vite build', typecheck: 'vue-tsc --noEmit' },
        dependencies: {
          '@ui-sdk/core': '0.1.0-beta.25',
          '@ui-sdk/vue': '0.1.0-beta.25',
          vue: '^3.5.0',
        },
        devDependencies: {
          '@tailwindcss/vite': '^4',
          '@types/node': '^24',
          '@vitejs/plugin-vue': '^6',
          tailwindcss: '^4',
          typescript: '5.9.3',
          vite: '^8',
          'vue-tsc': '^3',
        },
      },
      null,
      2,
    ),
    'index.html': '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
    'env.d.ts': "/// <reference types=\"vite/client\" />\ndeclare module '*.vue' {\n  import type { DefineComponent } from 'vue';\n  const component: DefineComponent<object, object, unknown>;\n  export default component;\n}\n",
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          paths: { '@/*': ['./src/*'] },
          baseUrl: '.',
          types: ['vite/client'],
        },
        include: ['src/**/*.ts', 'src/**/*.vue', 'env.d.ts', 'vite.config.ts'],
      },
      null,
      2,
    ),
    'vite.config.ts':
      "import { defineConfig } from 'vite';\nimport vue from '@vitejs/plugin-vue';\nimport tailwindcss from '@tailwindcss/vite';\nimport { fileURLToPath } from 'node:url';\n\nexport default defineConfig({\n  plugins: [vue(), tailwindcss()],\n  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },\n});\n",
    'src/index.css': '@import "tailwindcss";\n',
    'src/main.ts': "import { createApp } from 'vue';\nimport './index.css';\nimport App from './App.vue';\n\ncreateApp(App).mount('#app');\n",
    'src/App.vue': vueApp(items),
  };
}

function vueApp(items) {
  const imports = items
    .map((name) => `import Ui${pascal(name)} from '@/components/ui/${name}.vue';`)
    .join('\n');
  const uses = items.map((name) => `      <Ui${pascal(name)} />`).join('\n');
  return `<script setup lang="ts">\n${imports}\n</script>\n\n<template>\n  <main>\n${uses}\n  </main>\n</template>\n`;
}


// shadcn CLI's "use client" transform eats the leading comment block that sits
// above the directive: the installed React file keeps `"use client";` but loses
// the provenance comment. The record keeps the header (validated by the
// manifest/provenance gates); the install gate compares the CLI-normalized
// content, and Vue content must match byte-for-byte.
function normalizeReactInstalled(content) {
  const match = /^\s*\/\*[\s\S]*?\*\/\s*(["']use client["']\s*;?\s*\n)/.exec(content);
  return match ? content.slice(match[0].length - match[1].length) : content;
}

function pascal(name) {
  return name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function findPackageFile(projectDir, name) {
  const matches = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === name) matches.push(abs);
    }
  };
  walk(projectDir);
  return matches;
}

async function smokeBinding({ binding, repoRoot, server, items, workDir, note }) {
  const errors = [];
  const dir = join(workDir, `smoke-${binding}`);
  mkdirSync(dir, { recursive: true });
  const registries =
    binding === 'react'
      ? { '@sched': `${server.url}/r/{name}.json`, '@sched-vue': `${server.url}/r/vue/{name}.json` }
      : { '@sched': `${server.url}/r/{name}.json`, '@sched-vue': `${server.url}/r/vue/{name}.json` };
  const files = binding === 'react' ? reactProject(items, registries) : vueProject(items, registries);
  files['.npmrc'] = `registry=${server.url}/\n`;
  writeProject(dir, files);

  const npmEnv = {
    npm_config_registry: `${server.url}/`,
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    REGISTRY_URL: `${server.url}/r`,
  };

  // 1) install the clean project skeleton (peers included, per docs recipe).
  // The local registry proxy occasionally truncates a resolve; verify sentinel
  // dev packages landed and retry once instead of failing on a flaky fetch.
  let install = await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, env: npmEnv });
  if (install.ok && !existsSync(join(dir, 'node_modules', 'vite'))) {
    install = await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, env: npmEnv });
  }
  if (!install.ok || !existsSync(join(dir, 'node_modules', 'vite'))) {
    errors.push(`${binding}: npm install failed: ${(install.stderr || install.stdout).slice(-800)}`);
    return errors;
  }

  // 2) install records: first item by direct URL, the rest through the namespace
  const cli = binding === 'react' ? 'shadcn@4.24.8' : 'shadcn-vue@2.9.0';
  const [first, ...rest] = items;
  const directPath = binding === 'react' ? `${server.url}/r/${first}.json` : `${server.url}/r/vue/${first}.json`;
  const ns = binding === 'react' ? '@sched' : '@sched-vue';
  const addDirect = await run('npx', ['-y', cli, 'add', directPath, '--yes', '--overwrite', '--cwd', dir], { cwd: dir, env: npmEnv });
  if (!addDirect.ok) {
    errors.push(`${binding}: add by URL failed: ${(addDirect.stderr || addDirect.stdout).slice(-800)}`);
  }
  if (rest.length > 0) {
    const addNs = await run(
      'npx',
      ['-y', cli, 'add', ...rest.map((name) => `${ns}/${name}`), '--yes', '--overwrite', '--cwd', dir],
      { cwd: dir, env: npmEnv },
    );
    if (!addNs.ok) {
      errors.push(`${binding}: add via namespace failed (code ${addNs.code}): stdout=${addNs.stdout.slice(-1200)} stderr=${addNs.stderr.slice(-600)}`);
    }
  }
  if (errors.length > 0) return errors;

  // 3) installed file == record content (sha256, UTF-8 LF) by target
  for (const name of items) {
    const recordPath = binding === 'react' ? join(repoRoot, `docs/public/ui/r/${name}.json`) : join(repoRoot, `docs/public/ui/r/vue/${name}.json`);
    const record = JSON.parse(readFileSync(recordPath, 'utf8'));
    for (const file of record.files) {
      const isVue = file.target.endsWith('.vue');
      const expectedSource = binding === 'react' && !isVue ? normalizeReactInstalled(file.content) : file.content;
      const expected = createHash('sha256').update(lfNormalize(expectedSource), 'utf8').digest('hex');
      const byTarget = join(dir, 'src', file.target);
      const candidates = existsSync(byTarget)
        ? [byTarget]
        : findPackageFile(dir, `${name}${isVue ? '.vue' : '.tsx'}`);
      if (candidates.length === 0) {
        errors.push(`${binding}/${name}: installed file for target ${file.target} not found`);
        continue;
      }
      if (candidates[0] !== byTarget) {
        errors.push(`${binding}/${name}: installed file not at target src/${file.target}`);
        continue;
      }
      const installedText = readFileSync(candidates[0], 'utf8');
      const actual = createHash('sha256').update(lfNormalize(installedText), 'utf8').digest('hex');
      if (actual !== expected) errors.push(`${binding}/${name}: sha256(${file.target}) != record content`);
      if (binding === 'react' && !installedText.includes('"use client"')) {
        errors.push(`${binding}/${name}: installed file lost the "use client" directive`);
      }
    }
  }

  // 4) @ui-sdk/core single copy
  const ls = await run('npm', ['ls', '@ui-sdk/core', '--all'], { cwd: dir, env: npmEnv });
  const coreLines = `${ls.stdout}`
    .split(/\r?\n/)
    .filter((line) => line.includes('@ui-sdk/core@') && !line.includes('deduped'));
  if (coreLines.length !== 1 || !coreLines[0].includes('@ui-sdk/core@0.1.0-beta.25')) {
    errors.push(`${binding}: expected one @ui-sdk/core@0.1.0-beta.25 copy, got: ${coreLines.join(' | ') || ls.stdout.trim()}`);
  }

  // 5) typecheck + build
  const bin = (tool) => join(dir, 'node_modules', '.bin', process.platform === 'win32' ? `${tool}.cmd` : tool);
  const typecheck = await run(bin(binding === 'react' ? 'tsc' : 'vue-tsc'), ['--noEmit'], { cwd: dir, env: npmEnv });
  if (!typecheck.ok) errors.push(`${binding}: typecheck failed: ${(typecheck.stdout || typecheck.stderr).slice(-1200)}`);
  const build = await run(bin('vite'), ['build'], { cwd: dir, env: npmEnv });
  if (!build.ok) errors.push(`${binding}: vite build failed: ${(build.stdout || build.stderr).slice(-1200)}`);
  if (errors.length === 0) note(`install-smoke ${binding}: ${items.length} items (URL + ${ns}/*), typecheck + build ok, single @ui-sdk/core`);
  return errors;
}

export async function runInstallSmoke({ repoRoot, items, note }) {
  const errors = [];
  const workDir = mkdtempSync(join(tmpdir(), 'sched-install-smoke-'));
  let server;
  try {
    const packed = packHeadless(repoRoot, workDir);
    server = await startGateServer({ repoRoot, packed });
    for (const binding of ['react', 'vue']) {
      const bindingErrors = await smokeBinding({ binding, repoRoot, server, items, workDir, note });
      errors.push(...bindingErrors);
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (server) await server.close();
    if (process.env.UI_GATE_KEEP) {
      note(`install-smoke: kept ${workDir}`);
    } else {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
  return { errors };
}
