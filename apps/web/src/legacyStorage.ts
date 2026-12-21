/**
 * v0.21: browser settings saved before the rename to Tagzon (language, theme, AI model, loop-check queue and names)
 * were stored as "technician.*". Copy each to its "tagzon.*" key once, unless that key already exists, so nothing
 * is lost; the old keys are removed afterwards. Imported first by main.tsx, before any module reads localStorage.
 */
export function migrateLegacyStorage(storage: Storage | undefined = globalThis.localStorage): number {
  if (!storage) return 0;
  let moved = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith('technician.')) keys.push(k);
    }
    for (const k of keys) {
      const to = `tagzon.${k.slice('technician.'.length)}`;
      const v = storage.getItem(k);
      if (v !== null && storage.getItem(to) === null) {
        storage.setItem(to, v);
        moved++;
      }
      // remove only once the value is safe under the new key
      if (storage.getItem(to) !== null) storage.removeItem(k);
    }
  } catch {
    // storage blocked (private mode, quota): the app works without it
  }
  return moved;
}

migrateLegacyStorage();
