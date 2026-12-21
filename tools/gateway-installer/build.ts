/**
 * Builds the LogiPulse Gateway Windows installer (v0.19): the gateway as a Windows service, no Node.js, npm or
 * repository needed on the plant PC.
 *
 *   npm run gateway:installer            stage + installer (needs Inno Setup's ISCC.exe, see findIscc)
 *   npm run gateway:installer -- --stage-only
 *
 * Output in dist/gateway-installer/:
 *   stage/node/node.exe (+ LICENSE)     the Node.js this script runs on (22 or later), so test with the same one
 *   stage/app/gateway.mjs               apps/gateway bundled into one file (esbuild)
 *   stage/LogiPulseGateway.exe/.xml    WinSW 2.15.0 (pinned SHA-256, cached in tools/gateway-installer/.cache)
 *   stage/licences/                     third-party licences (Node.js, WinSW, bundled packages)
 *   LogiPulseGateway-Setup-<v>.exe     the installer (gateway.iss)
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, '../..');
export const SERVICE_ID = 'LogiPulseGateway';

/** Pinned downloads: checked on every build, a changed file stops the build. */
export const WINSW = {
  version: '2.15.0',
  exe: {
    url: 'https://github.com/winsw/winsw/releases/download/v2.15.0/WinSW-x64.exe',
    sha256: '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a',
  },
  licence: {
    url: 'https://raw.githubusercontent.com/winsw/winsw/v2.15.0/LICENSE.txt',
    sha256: '1cdf703c10a70e5973bf3acf2a5eeabe7746237155b92db2034aeae26fdf7802',
  },
};

/** apps/gateway/src/main.ts as one ES module for Node 22; also returns the files that went into it. */
export async function bundleGateway(outDir: string): Promise<{ outfile: string; inputs: string[] }> {
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, 'gateway.mjs');
  const r = await build({
    entryPoints: [join(ROOT, 'apps/gateway/src/main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    // CommonJS packages (node-opcua) call require(): give the ES module one
    banner: { js: "import { createRequire as __gatewayRequire } from 'node:module'; const require = __gatewayRequire(import.meta.url);" },
    // optional peer of @ster5/global-mutex, loaded only when installed; the gateway does not use it
    external: ['proper-lockfile'],
    legalComments: 'none',
    metafile: true,
    logLevel: 'warning',
  });
  return { outfile, inputs: Object.keys(r.metafile.inputs).map((p) => resolve(ROOT, p)) };
}

/** Name, version, licence and licence text of every npm package bundled into the gateway. */
export function thirdPartyNotices(inputs: string[]): string {
  const roots = new Set<string>();
  for (const p of inputs) {
    const parts = p.split(/[\\/]/);
    const i = parts.lastIndexOf('node_modules');
    if (i < 0) continue;
    roots.add(parts.slice(0, i + (parts[i + 1]?.startsWith('@') ? 3 : 2)).join('/'));
  }
  const entries = [...roots].map((dir) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string; author?: unknown };
    const file = readdirSync(dir).find((n) => /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(n));
    // no licence file: the README's licence section (some old packages state it only there)
    const readme = readdirSync(dir).find((n) => /^readme(\.|$)/i.test(n));
    const section = readme ? /^#+\s*licen[cs]e\b[^\n]*\n([\s\S]*?)(?=^#|(?![\s\S]))/im.exec(readFileSync(join(dir, readme), 'utf8'))?.[1].trim() : undefined;
    const license = pkg.license ?? (section && /\bMIT\b/.test(section) ? 'MIT, per README' : 'not stated');
    const text = file
      ? readFileSync(join(dir, file), 'utf8').trim()
      : `No licence file in the package. Licence: ${license}.${section ? `\nFrom ${readme}:\n${section}` : ''}`;
    return { name: pkg.name, version: pkg.version, license, text };
  });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const head = `Third-party software in the LogiPulse Gateway (app\\gateway.mjs): ${entries.length} npm packages.\n`;
  return head + entries.map((e) => `\n${'='.repeat(78)}\n${e.name} ${e.version} (${e.license})\n${'='.repeat(78)}\n${e.text}\n`).join('');
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function pinned(name: string, p: { url: string; sha256: string }): Promise<Buffer> {
  const cache = join(here, '.cache', name);
  let b: Buffer | undefined = existsSync(cache) ? readFileSync(cache) : undefined;
  if (!b || sha256(b) !== p.sha256) {
    console.log(`  downloading ${p.url}`);
    const r = await fetch(p.url, { redirect: 'follow' });
    if (!r.ok) throw new Error(`${p.url}: HTTP ${r.status}`);
    b = Buffer.from(await r.arrayBuffer());
    if (sha256(b) !== p.sha256) throw new Error(`${p.url}: SHA-256 ${sha256(b)} is not the pinned ${p.sha256}`);
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, b);
  }
  return b;
}

export async function stage(stageDir: string): Promise<void> {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) throw new Error(`Run the build with Node.js 22 or later (this is ${process.version}): its node.exe goes into the installer`);
  if (process.platform !== 'win32') throw new Error('Build on Windows: the installer ships this Node.js (node.exe)');
  rmSync(stageDir, { recursive: true, force: true });
  const dirs = ['node', 'app', 'licences'].map((d) => join(stageDir, d));
  for (const d of dirs) mkdirSync(d, { recursive: true });

  console.log('  bundling apps/gateway');
  const { inputs } = await bundleGateway(join(stageDir, 'app'));
  writeFileSync(join(stageDir, 'licences/bundled-packages.txt'), thirdPartyNotices(inputs));

  console.log(`  node.exe ${process.version} from ${process.execPath}`);
  copyFileSync(process.execPath, join(stageDir, 'node/node.exe'));
  const nodeLicence = join(dirname(process.execPath), 'LICENSE');
  if (!existsSync(nodeLicence)) throw new Error(`Node.js LICENSE not found beside ${process.execPath}`);
  copyFileSync(nodeLicence, join(stageDir, 'licences/nodejs-LICENSE.txt'));

  console.log(`  WinSW ${WINSW.version}`);
  writeFileSync(join(stageDir, `${SERVICE_ID}.exe`), await pinned(`WinSW-x64-${WINSW.version}.exe`, WINSW.exe));
  writeFileSync(join(stageDir, 'licences/winsw-LICENSE.txt'), await pinned(`WinSW-LICENSE-${WINSW.version}.txt`, WINSW.licence));
  copyFileSync(join(here, 'service.xml'), join(stageDir, `${SERVICE_ID}.xml`));
}

/** ISCC.exe: ISCC env, a portable copy in %USERPROFILE%\tools\innosetup*, or a normal Inno Setup 6/7 install. */
export function findIscc(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates: string[] = [];
  if (env.ISCC) candidates.push(env.ISCC);
  const tools = join(env.USERPROFILE ?? '', 'tools');
  if (existsSync(tools)) for (const d of readdirSync(tools).filter((n) => /^innosetup/i.test(n)).sort().reverse()) candidates.push(join(tools, d, 'ISCC.exe'));
  for (const pf of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')]) {
    if (pf) for (const v of ['7', '6']) candidates.push(join(pf, `Inno Setup ${v}`, 'ISCC.exe'));
  }
  return candidates.find((c) => existsSync(c));
}

async function main() {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
  const out = join(ROOT, 'dist/gateway-installer');
  const stageDir = join(out, 'stage');
  console.log(`LogiPulse Gateway installer ${version}`);
  await stage(stageDir);
  console.log(`  staged in ${stageDir}`);
  if (process.argv.includes('--stage-only')) return;

  const iscc = findIscc();
  if (!iscc) {
    console.error('\nInno Setup (ISCC.exe) not found. Install Inno Setup 6.3 or later, or set ISCC=<path to ISCC.exe>,');
    console.error('then run this again. The staged files above are complete.');
    process.exit(2);
  }
  console.log(`  compiling with ${iscc}`);
  const r = spawnSync(iscc, ['/Q', `/DAppVersion=${version}`, `/DStageDir=${stageDir}`, `/O${out}`, join(here, 'gateway.iss')], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
  console.log(`\nInstaller: ${join(out, `LogiPulseGateway-Setup-${version}.exe`)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
