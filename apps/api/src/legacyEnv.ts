/**
 * v0.21: the product is called Tagzon and its settings TAGZON_*. Settings under the old name TECHNICIAN_* (deploy/.env
 * files, service definitions, shell profiles written before the rename) still work: each one fills the TAGZON_*
 * setting of the same name unless that is set too, in which case the new name wins.
 *
 * Imported first by every entry point (main, seed, resetPassword, feedSign, licence/issue), before any module that
 * reads process.env. Worker threads start from a copy of this process's environment, so they see the result.
 */
export const LEGACY_PREFIX = 'TECHNICIAN_';
export const PREFIX = 'TAGZON_';

/** Copies TECHNICIAN_X to TAGZON_X where TAGZON_X is unset; returns the names that were taken over. */
export function applyLegacyEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const taken: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(LEGACY_PREFIX) || v === undefined) continue;
    const name = PREFIX + k.slice(LEGACY_PREFIX.length);
    if (env[name] === undefined) {
      env[name] = v;
      taken.push(name);
    }
  }
  return taken;
}

const taken = applyLegacyEnv();
if (taken.length && !process.env.VITEST) {
  console.warn(`Settings named TECHNICIAN_* are read as TAGZON_* (${taken.length}); rename them in your .env when convenient.`);
}
