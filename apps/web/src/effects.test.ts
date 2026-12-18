import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * An effect may return only nothing or a cleanup function. `useEffect(() => expr, ...)` returns whatever expr
 * returns, and some browser APIs now return Promises (scrollIntoView in current Edge/Chrome): React then calls the
 * Promise as a cleanup and the whole page goes blank ("destroy is not a function"). Effects use a block body, or
 * return a cleanup arrow (`() => () => ...`).
 */
describe('effects', () => {
  it('never return the value of an expression', () => {
    const root = path.dirname(fileURLToPath(import.meta.url));
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.test.ts')) {
          fs.readFileSync(p, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              // an expression body returns its value; an async effect always returns a Promise
              const expressionBody = /use(?:Layout)?Effect\(\s*\(\)\s*=>\s*(?![{\s]|\(\)\s*=>)/.test(line);
              const asyncEffect = /use(?:Layout)?Effect\(\s*async\b/.test(line);
              if (expressionBody || asyncEffect) bad.push(`${path.relative(root, p)}:${i + 1}`);
            });
        }
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });
});
