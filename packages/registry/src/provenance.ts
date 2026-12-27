import type { Binding } from './pins.js';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const EXACT_PIN = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isExactPin(value: string): boolean {
  return EXACT_PIN.test(value);
}

/** Splits a pin `name@version` into its package name. */
export function pinName(pin: string): string {
  const at = pin.lastIndexOf('@');
  return at > 0 ? pin.slice(0, at) : pin;
}

/** Provenance block of a source file: leading /** ... *\/ (react) or <!-- ... --> (vue). */
function headerBlock(source: string, binding: Binding): string | null {
  if (binding === 'vue') {
    const m = /^\s*<!--([\s\S]*?)-->/.exec(source);
    return m ? (m[1] ?? '') : null;
  }
  const m = /^\s*\/\*([\s\S]*?)\*\//.exec(source);
  return m ? (m[1] ?? '') : null;
}

/**
 * Provenance rule (requirements:166 §7): every item source carries a leading header
 * with `Provenance:`, origin (own-work | graffa@<sha>), `license=MIT` and MIT wording.
 */
export function validateProvenance(source: string, binding: Binding): ValidationResult {
  const errors: string[] = [];
  const header = headerBlock(source, binding);
  if (header === null) {
    errors.push('provenance header missing: file must start with a provenance comment block');
    return { ok: false, errors };
  }
  const text = header.trim();
  if (!/provenance\s*:/i.test(text)) errors.push('provenance header missing "Provenance:" marker');
  const origin = /origin\s*=\s*([^,\s]+)/i.exec(text);
  if (!origin) {
    errors.push('provenance header missing "origin="');
  } else if ((origin[1] ?? '').toLowerCase().startsWith('graffa@')) {
    if (!/^graffa@[0-9a-f]{7,}$/i.test(origin[1] ?? '')) {
      errors.push('graffa provenance must carry a commit (origin=graffa@<sha>)');
    }
  } else if ((origin[1] ?? '').toLowerCase() !== 'own-work') {
    errors.push(`provenance origin must be "own-work" or "graffa@<sha>" (got ${origin[1]})`);
  }
  if (!/license\s*=\s*MIT\b/.test(text)) errors.push('provenance header must declare license=MIT');
  if (!/\bMIT\b/.test(text)) errors.push('provenance header missing license (MIT)');
  return { ok: errors.length === 0, errors };
}
