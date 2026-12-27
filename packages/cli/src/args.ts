/** Usage error → exit code 2 (bad flags/arguments, never a data error). */
export class UsageError extends Error {}

export type FlagType = 'string' | 'boolean';
export type FlagSpec = Record<string, FlagType>;

/** Minimal per-command flag parser. Unknown flag / missing value → UsageError. */
export function parseCommandArgs(
  args: string[],
  spec: FlagSpec,
): { values: Record<string, string | boolean>; positionals: string[] } {
  const values: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq >= 0 ? a.slice(0, eq) : a;
      const def = spec[name];
      if (!def) throw new UsageError(`unknown option '${name}'`);
      if (def === 'boolean') {
        if (eq >= 0) throw new UsageError(`option '${name}' does not take a value`);
        values[name] = true;
      } else {
        const v = eq >= 0 ? a.slice(eq + 1) : args[++i];
        if (v === undefined) throw new UsageError(`missing value for ${name}`);
        values[name] = v;
      }
    } else {
      positionals.push(a);
    }
  }
  return { values, positionals };
}

export function printJson(body: unknown): void {
  process.stdout.write(JSON.stringify(body, null, 2) + '\n');
}
