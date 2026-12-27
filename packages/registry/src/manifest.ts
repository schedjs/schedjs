import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BINDINGS,
  DOCS_BASE_URL,
  PINS,
  REGISTRY_BASE_URL,
  REGISTRY_VERSION,
  type Binding,
} from './pins.js';
import { isExactPin, pinName, validateProvenance, type ValidationResult } from './provenance.js';

export type RegistryItemType = 'registry:component' | 'registry:block';

export interface RegistryFile {
  path: string;
  target: string;
  type?: RegistryItemType;
}

export interface BindingRecord {
  dependencies: string[];
  peerDependencies: string[];
  registryDependencies: string[];
  files: RegistryFile[];
}

export interface RegistryItemManifest {
  name: string;
  type: RegistryItemType;
  title: string;
  description: string;
  docs: string;
  version: string;
  records: Record<Binding, BindingRecord>;
}

export interface ValidateManifestOptions {
  /**
   * Gate: manifest.version must equal this. Defaults to REGISTRY_VERSION
   * (the @schedjs/ui-registry package version); override only for tests.
   */
  expectedVersion?: string;
}

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ITEM_TYPES: readonly string[] = ['registry:component', 'registry:block'];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extensionOf(binding: Binding): string {
  return binding === 'react' ? '.tsx' : '.vue';
}

function forbiddenBindingPackages(binding: Binding): string[] {
  return [binding === 'react' ? '@ui-sdk/vue' : '@ui-sdk/react'];
}

function checkPinList(
  list: unknown,
  field: string,
  binding: Binding,
  errors: string[],
): string[] {
  if (!Array.isArray(list)) {
    errors.push(`records.${binding}.${field}: must be an array`);
    return [];
  }
  const out: string[] = [];
  const names = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      errors.push(`records.${binding}.${field}: entries must be non-empty strings`);
      continue;
    }
    if (!isExactPin(entry)) {
      errors.push(`records.${binding}.${field}: "${entry}" is not an exact pin (name@x.y.z)`);
      continue;
    }
    const pkg = pinName(entry);
    if (names.has(pkg)) {
      errors.push(`records.${binding}.${field}: duplicate package "${pkg}"`);
      continue;
    }
    names.add(pkg);
    out.push(entry);
  }
  return out;
}

function checkDependencies(binding: Binding, name: string, deps: string[], errors: string[]) {
  for (const dep of deps.map(pinName)) {
    if (dep === '@ui-sdk/core' || dep.startsWith('@ui-sdk/')) {
      errors.push(`records.${binding}.dependencies: "${dep}" must be declared in peerDependencies (only peer)`);
    }
  }
  const itemEntry = name === '' ? undefined : PINS.items[name];
  if (name !== '' && itemEntry !== undefined) {
    const allowed = [...PINS[binding].dependencies, ...(itemEntry.dependencies[binding] ?? [])];
    for (const dep of deps) {
      if (!allowed.includes(dep)) {
        errors.push(
          `records.${binding}.dependencies: "${dep}" is not in the normative pin list (requirements:166 §8): ${allowed.join(', ')}`,
        );
      }
    }
    for (const pin of allowed) {
      if (!deps.includes(pin)) {
        errors.push(`records.${binding}.dependencies: required exact pin missing: ${pin}`);
      }
    }
  }
}

function checkPeers(binding: Binding, peers: string[], errors: string[]) {
  const peerNames = peers.map(pinName);
  for (const forbidden of forbiddenBindingPackages(binding)) {
    if (peerNames.includes(forbidden)) {
      errors.push(`records.${binding}.peerDependencies: sister binding package "${forbidden}" is forbidden`);
    }
  }
  const required = PINS[binding].peerDependencies;
  for (const pin of required) {
    if (!peers.includes(pin)) {
      errors.push(`records.${binding}.peerDependencies: required exact pin missing: ${pin}`);
    }
  }
  for (const pin of peers) {
    if (!required.includes(pin)) {
      errors.push(
        `records.${binding}.peerDependencies: "${pin}" is not in the normative peer list: ${required.join(', ')}`,
      );
    }
  }
}

function checkRegistryDeps(binding: Binding, name: string, deps: unknown, errors: string[]) {
  if (!Array.isArray(deps)) {
    errors.push(`records.${binding}.registryDependencies: must be an array`);
    return;
  }
  const base = escapeRe(REGISTRY_BASE_URL);
  const ownPrefix = binding === 'react' ? '@sched/' : '@sched-vue/';
  const sisterPrefix = binding === 'react' ? '@sched-vue/' : '@sched/';
  const ownUrl = binding === 'react' ? `${REGISTRY_BASE_URL}/` : `${REGISTRY_BASE_URL}/vue/`;
  const itemPath = '[a-z0-9]+(-[a-z0-9]+)*';
  const ownUrlRe =
    binding === 'react'
      ? new RegExp(`^${base}/${itemPath}\\.json$`)
      : new RegExp(`^${base}/vue/${itemPath}\\.json$`);
  const sisterUrlRe =
    binding === 'react'
      ? new RegExp(`^${base}/vue/${itemPath}\\.json$`)
      : new RegExp(`^${base}/${itemPath}\\.json$`);
  const itemRe = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  const seen = new Set<string>();
  for (const entry of deps) {
    if (typeof entry !== 'string' || entry.length === 0) {
      errors.push(`records.${binding}.registryDependencies: entries must be non-empty strings`);
      continue;
    }
    if (seen.has(entry)) {
      errors.push(`records.${binding}.registryDependencies: duplicate entry "${entry}"`);
      continue;
    }
    seen.add(entry);
    if (entry.startsWith(sisterPrefix) || sisterUrlRe.test(entry)) {
      errors.push(
        `records.${binding}.registryDependencies: "${entry}" references the sister binding of "${name}" (forbidden)`,
      );
      continue;
    }
    if (entry.startsWith(ownPrefix)) {
      const item = entry.slice(ownPrefix.length);
      if (!itemRe.test(item)) {
        errors.push(`records.${binding}.registryDependencies: "${entry}" is not a kebab-case item ref`);
      } else if (item === name) {
        errors.push(`records.${binding}.registryDependencies: "${entry}" is a self-reference (forbidden)`);
      } else if (PINS.items[item] === undefined) {
        errors.push(`records.${binding}.registryDependencies: "${entry}" points at unknown item "${item}" (no PINS.items entry)`);
      }
      continue;
    }
    if (ownUrlRe.test(entry)) {
      const item = entry.slice(ownUrl.length).replace(/\.json$/, '');
      if (item === name) {
        errors.push(`records.${binding}.registryDependencies: "${entry}" is a self-reference (forbidden)`);
      } else if (PINS.items[item] === undefined) {
        errors.push(`records.${binding}.registryDependencies: "${entry}" points at unknown item "${item}" (no PINS.items entry)`);
      }
      continue;
    }
    errors.push(
      `records.${binding}.registryDependencies: "${entry}" must be ${ownPrefix}<item> or a ${ownUrl}<item>.json URL`,
    );
  }
}

function checkFiles(binding: Binding, name: string, type: string, files: unknown, errors: string[]) {
  if (!Array.isArray(files) || files.length === 0) {
    errors.push(`records.${binding}.files: must be a non-empty array`);
    return;
  }
  const ext = extensionOf(binding);
  const expectedTarget = `components/ui/${name}${ext}`;
  const expectedPath = `${binding}/${name}${ext}`;
  for (const [i, file] of files.entries()) {
    if (!isObject(file)) {
      errors.push(`records.${binding}.files[${i}]: must be an object`);
      continue;
    }
    const { path, target, type: fileType } = file;
    if (!isNonEmptyString(path)) {
      errors.push(`records.${binding}.files[${i}].path: required non-empty string`);
    } else if (path !== expectedPath) {
      errors.push(
        `records.${binding}.files[${i}].path: "${path}" must be ${expectedPath} (relative, no traversal)`,
      );
    }
    if (!isNonEmptyString(target)) {
      errors.push(`records.${binding}.files[${i}].target: required non-empty string`);
    } else if (target !== expectedTarget) {
      errors.push(`records.${binding}.files[${i}].target: "${target}" must be ${expectedTarget}`);
    }
    if (fileType !== undefined && fileType !== type) {
      errors.push(`records.${binding}.files[${i}].type: must be omitted or equal item.type (${type})`);
    }
  }
}

/**
 * Runtime validator for an item manifest (requirements:166 §1, §5, §8, §9).
 * Validates shared fields + both binding records.
 */
export function validateManifest(
  input: unknown,
  options: ValidateManifestOptions = {},
): ValidationResult & { item?: RegistryItemManifest } {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ['manifest: must be a JSON object'] };
  }
  const expectedVersion = options.expectedVersion ?? REGISTRY_VERSION;

  const name = input.name;
  if (!isNonEmptyString(name)) {
    errors.push('name: required non-empty string');
  } else if (!KEBAB.test(name)) {
    errors.push(`name: "${name}" must be kebab-case (a-z0-9 + single dashes)`);
  }
  const itemName = isNonEmptyString(name) && KEBAB.test(name) ? name : '';

  if (!isNonEmptyString(input.type) || !ITEM_TYPES.includes(input.type)) {
    errors.push('type: required, one of registry:component | registry:block');
  }
  const type = isNonEmptyString(input.type) ? input.type : '';

  if (!isNonEmptyString(input.title)) errors.push('title: required non-empty string');
  if (!isNonEmptyString(input.description)) {
    errors.push('description: required non-empty string');
  } else if (/[\r\n]/.test(input.description)) {
    errors.push('description: must be a single line (frontmatter description)');
  }
  if (!isNonEmptyString(input.docs)) {
    errors.push('docs: required non-empty string');
  } else if (!/^https?:\/\/\S+$/.test(input.docs)) {
    errors.push('docs: must be an http(s) URL');
  } else if (itemName !== '' && input.docs !== `${DOCS_BASE_URL}/${itemName}`) {
    errors.push(`docs: must be exactly ${DOCS_BASE_URL}/${itemName}`);
  }
  if (!isNonEmptyString(input.version)) {
    errors.push('version: required non-empty string');
  } else if (!SEMVER.test(input.version)) {
    errors.push(`version: "${input.version}" must be semver (x.y.z)`);
  } else if (input.version !== expectedVersion) {
    errors.push(
      `version: manifest ${input.version} != registry.json/package version ${expectedVersion} (gate)`,
    );
  }

  if (itemName !== '' && PINS.items[itemName] === undefined) {
    errors.push(
      `name: "${itemName}" has no entry in PINS.items (add its normative pins to packages/registry/src/pins.ts)`,
    );
  }

  const records = input.records;
  if (!isObject(records)) {
    errors.push('records: required object with react and vue records');
    return { ok: false, errors };
  }
  for (const binding of BINDINGS) {
    const rec = records[binding];
    if (!isObject(rec)) {
      errors.push(`records.${binding}: required object`);
      continue;
    }
    const deps = checkPinList(rec.dependencies, 'dependencies', binding, errors);
    const peers = checkPinList(rec.peerDependencies, 'peerDependencies', binding, errors);
    checkDependencies(binding, itemName, deps, errors);
    checkPeers(binding, peers, errors);
    checkRegistryDeps(binding, itemName, rec.registryDependencies, errors);
    checkFiles(binding, itemName, type, rec.files, errors);
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors, item: input as unknown as RegistryItemManifest };
}

/** Validates manifest + on-disk sources (existence + provenance header). */
export function validateItemDir(
  dir: string,
  options: ValidateManifestOptions = {},
): ValidationResult & { item?: RegistryItemManifest } {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: [`manifest.json: missing in ${dir}`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`manifest.json: invalid JSON (${String(e)})`] };
  }
  const res = validateManifest(parsed, options);
  if (!res.ok || !res.item) return res;
  const errors: string[] = [];
  let graffaPort = false;
  for (const binding of BINDINGS) {
    for (const file of res.item.records[binding].files) {
      const abs = join(dir, file.path);
      if (!existsSync(abs)) {
        errors.push(`records.${binding}: missing source file ${file.path}`);
        continue;
      }
      const source = readFileSync(abs, 'utf8');
      if (/origin\s*=\s*graffa@/i.test(source)) graffaPort = true;
      const prov = validateProvenance(source, binding);
      for (const e of prov.errors) errors.push(`${file.path}: ${e}`);
    }
  }
  // requirement 166 §5: a graffa port carries its attribution next to the manifest
  if (graffaPort && !existsSync(join(dir, 'PROVENANCE.md'))) {
    errors.push('PROVENANCE.md: required for a graffa@ port item');
  }
  if (errors.length > 0) return { ok: false, errors };
  return res;
}
