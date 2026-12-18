// Production build of the API: bundles our own TypeScript (the API and the @technician/* workspace packages) into
// minified JavaScript in apps/api/dist, without source maps. npm dependencies stay external and are installed
// with `npm ci --omit=dev` in the image, so the customer image contains no TypeScript source of ours.
//   node apps/api/build.mjs        (run from the repo root or apps/api)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outdir = join(here, 'dist');
const version = JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8')).version ?? '0.0.0';

/** Bare imports of npm packages stay external; @technician/* workspace packages and relative imports are bundled. */
const externalNpm = {
  name: 'external-npm',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point' || isAbsolute(args.path)) return undefined;
      if (args.path.startsWith('@technician/') || args.path.startsWith('node:')) return undefined;
      return { path: args.path, external: true };
    });
  },
};

rmSync(outdir, { recursive: true, force: true });
await build({
  entryPoints: {
    main: join(here, 'src/main.ts'),
    // Loaded by parseExportJob.ts as ./parseWorker.js next to main.js.
    parseWorker: join(here, 'src/parseWorker.ts'),
    // Run in the container: node api/resetPassword.js <username>
    resetPassword: join(here, 'src/resetPassword.ts'),
  },
  outdir,
  outExtension: { '.js': '.js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  plugins: [externalNpm],
  define: { __TECHNICIAN_VERSION__: JSON.stringify(version) },
  logLevel: 'info',
});

// v0.14: the TIA export helper ships with the API, which hands it out in the TIA export kit (tiaExportKit.ts)
mkdirSync(join(outdir, 'tia-export'), { recursive: true });
copyFileSync(join(here, '../../tools/tia-export/Export-ToTechnician.ps1'), join(outdir, 'tia-export', 'Export-ToTechnician.ps1'));
