/**
 * Builds the LogiPulse gateway package for Linux (v0.20): a .tar.gz with the bundled gateway, the official Node.js
 * build for the target, a hardened systemd unit and install.sh / uninstall.sh. For DIN-rail Linux boxes (Revolution
 * Pi, SIMATIC IOT2050 and other ARM64 Debian devices) and x64 Linux PCs or VMs.
 *
 *   npm run gateway:linux                    arm64 and x64
 *   npm run gateway:linux -- --arch arm64
 *
 * Output: dist/gateway-linux/logipulse-gateway-<version>-linux-<arch>.tar.gz (+ .sha256). On the box:
 *   tar -xzf logipulse-gateway-<v>-linux-arm64.tar.gz && sudo sh logipulse-gateway-<v>-linux-arm64/install.sh
 *
 * Node.js archives are pinned by SHA-256 (from nodejs.org SHASUMS256.txt) and cached in .cache/. The tarball is
 * written here (ustar + gzip) so file modes are right even when built on Windows.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { bundleGateway, ROOT, thirdPartyNotices } from './build';

const here = dirname(fileURLToPath(import.meta.url));

export type Arch = 'arm64' | 'x64';
export const NODE_LINUX = {
  version: '22.23.5',
  sha256: {
    arm64: '8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3',
    x64: 'c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1',
  } as Record<Arch, string>,
};
export const nodeArchiveName = (arch: Arch) => `node-v${NODE_LINUX.version}-linux-${arch}.tar.gz`;

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function nodeArchive(arch: Arch): Promise<Buffer> {
  const name = nodeArchiveName(arch);
  const cache = join(here, '.cache', name);
  if (existsSync(cache) && sha256(readFileSync(cache)) === NODE_LINUX.sha256[arch]) return readFileSync(cache);
  const url = `https://nodejs.org/dist/v${NODE_LINUX.version}/${name}`;
  console.log(`  downloading ${url}`);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (sha256(b) !== NODE_LINUX.sha256[arch]) throw new Error(`${url}: SHA-256 ${sha256(b)} is not the pinned ${NODE_LINUX.sha256[arch]}`);
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, b);
  return b;
}

export interface TarEntry {
  path: string;
  data?: Buffer;
  mode?: number;
}

/** A ustar archive (directories end in "/"), gzipped. Owner root, fixed mtime: the same input gives the same bytes. */
export function tarGz(entries: TarEntry[], mtime = 0): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const dir = e.path.endsWith('/');
    const data = dir ? Buffer.alloc(0) : (e.data ?? Buffer.alloc(0));
    let name = e.path;
    let prefix = '';
    if (Buffer.byteLength(name) > 100) {
      const cut = name.lastIndexOf('/', name.length - 2);
      prefix = name.slice(0, cut);
      name = name.slice(cut + 1);
      if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`path too long for ustar: ${e.path}`);
    }
    const h = Buffer.alloc(512);
    const put = (s: string, off: number, len: number) => h.write(s, off, len, 'utf8');
    const oct = (n: number, off: number, len: number) => put(n.toString(8).padStart(len - 1, '0') + '\0', off, len);
    put(name, 0, 100);
    oct(e.mode ?? (dir ? 0o755 : 0o644), 100, 8);
    oct(0, 108, 8);
    oct(0, 116, 8);
    oct(data.length, 124, 12);
    oct(mtime, 136, 12);
    h.fill(' ', 148, 156);
    put(dir ? '5' : '0', 156, 1);
    put('ustar\0', 257, 6);
    put('00', 263, 2);
    put('root', 265, 32);
    put('root', 297, 32);
    put(prefix, 345, 155);
    let sum = 0;
    for (const byte of h) sum += byte;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}

export function readme(version: string, arch: Arch): string {
  return `LogiPulse gateway for Linux (${arch})
Version: ${version}

Reads the PLC (read-only) and sends the values to LogiPulse over outbound HTTPS. No inbound ports, no VPN.

Install or upgrade (as root, systemd required):
  tar -xzf logipulse-gateway-${version}-linux-${arch}.tar.gz
  sudo sh logipulse-gateway-${version}-linux-${arch}/install.sh [--port 8088] [--proxy URL] [--proxy-bypass LIST]

Proxy: only if this network reaches the internet through one, e.g. --proxy http://proxy.plant.local:8080
(http://user:password@host:port if it needs a login; "--proxy none" removes it). Used for the connection to
LogiPulse only, never for the PLC. Stored in /var/lib/logipulse-gateway/proxy.json.

Pair it: the gateway's page listens on 127.0.0.1 only. From your PC:
  ssh -L 8088:127.0.0.1:8088 <user>@<box>
then open http://127.0.0.1:8088/ and paste the pairing code from LogiPulse (Online -> Settings -> Pair a
gateway), then the PLC password. Approve the PLC certificate in LogiPulse.

  Status        systemctl status logipulse-gateway
  Logs          journalctl -u logipulse-gateway -f
  Stop sending  the switch on the gateway's page, or: sudo -u logipulse-gateway touch /var/lib/logipulse-gateway/STOP
  Remove        sudo sh /opt/logipulse-gateway/uninstall.sh [--purge]

Files: /opt/logipulse-gateway (program, Node.js ${NODE_LINUX.version}), /var/lib/logipulse-gateway (pairing,
PLC passwords, buffer, certificates; readable by the service user only). Network needs: outbound TCP 443 to the
LogiPulse server, TCP 4840 (OPC UA) / 443 (Web API) / 102 (S7comm) to the PLC, DNS and NTP.
Third-party licences: licences/.
`;
}

export async function buildLinux(arch: Arch, version: string, outDir: string): Promise<string> {
  const top = `logipulse-gateway-${version}-linux-${arch}`;
  const tmp = mkdtempSync(join(tmpdir(), 'tech-gwlinux-'));
  try {
    const { outfile, inputs } = await bundleGateway(join(tmp, 'app'));
    const node = await nodeArchive(arch);
    const nodeLicence = await nodeLicenceText();
    const text = (p: string) => readFileSync(join(here, 'linux', p));
    const entries: TarEntry[] = [
      { path: `${top}/` },
      { path: `${top}/install.sh`, data: text('install.sh'), mode: 0o755 },
      { path: `${top}/uninstall.sh`, data: text('uninstall.sh'), mode: 0o755 },
      { path: `${top}/logipulse-gateway.service`, data: text('logipulse-gateway.service') },
      { path: `${top}/README.txt`, data: Buffer.from(readme(version, arch)) },
      { path: `${top}/${nodeArchiveName(arch)}`, data: node },
      { path: `${top}/app/` },
      { path: `${top}/app/gateway.mjs`, data: readFileSync(outfile) },
      { path: `${top}/licences/` },
      { path: `${top}/licences/bundled-packages.txt`, data: Buffer.from(thirdPartyNotices(inputs)) },
      { path: `${top}/licences/nodejs-LICENSE.txt`, data: nodeLicence },
    ];
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, `${top}.tar.gz`);
    const tgz = tarGz(entries, Math.floor(Date.now() / 1000));
    writeFileSync(out, tgz);
    writeFileSync(`${out}.sha256`, `${sha256(tgz)}  ${top}.tar.gz\n`);
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Node.js's LICENSE (the same text for every platform): beside the running node, as in the Windows build. */
async function nodeLicenceText(): Promise<Buffer> {
  const p = join(dirname(process.execPath), process.platform === 'win32' ? 'LICENSE' : '../LICENSE');
  if (!existsSync(p)) throw new Error(`Node.js LICENSE not found at ${p}`);
  return readFileSync(p);
}

async function main() {
  const i = process.argv.indexOf('--arch');
  const arg = i > 0 ? process.argv[i + 1] : undefined;
  if (arg && arg !== 'arm64' && arg !== 'x64') throw new Error('--arch is arm64 or x64');
  const arches: Arch[] = arg ? [arg as Arch] : ['arm64', 'x64'];
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
  console.log(`LogiPulse gateway for Linux ${version}`);
  for (const a of arches) console.log(`  ${await buildLinux(a, version, join(ROOT, 'dist/gateway-linux'))}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
