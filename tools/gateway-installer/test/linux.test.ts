/**
 * v0.20 Linux package: the tar writer gives a valid ustar archive with the right modes, and the systemd unit,
 * install.sh and the build agree. The package itself was tested end to end by hand (README.md, "Linux"): systemd
 * container, install.sh, pairing, OPC UA against the simulator, restart, upgrade, uninstall.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { NODE_LINUX, nodeArchiveName, readme, tarGz } from '../build-linux';

const dir = fileURLToPath(new URL('../linux/', import.meta.url));
const unit = readFileSync(join(dir, 'logipulse-gateway.service'), 'utf8');
const install = readFileSync(join(dir, 'install.sh'), 'utf8');

/** Minimal ustar reader: name, mode, type, data; checks every header checksum. */
function untar(tgz: Buffer) {
  const b = gunzipSync(tgz);
  const out: { path: string; mode: number; type: string; data: Buffer }[] = [];
  for (let off = 0; off + 512 <= b.length; ) {
    const h = b.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const str = (o: number, l: number) => h.subarray(o, o + l).toString('utf8').replace(/\0.*$/s, '');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    expect(parseInt(str(148, 8), 8)).toBe(sum);
    const size = parseInt(str(124, 12), 8);
    const prefix = str(345, 155);
    out.push({ path: (prefix ? `${prefix}/` : '') + str(0, 100), mode: parseInt(str(100, 8), 8), type: str(156, 1), data: b.subarray(off + 512, off + 512 + size) });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

describe('tarGz', () => {
  it('writes directories, files and modes that tar reads back', () => {
    const long = `top/${'d'.repeat(80)}/${'f'.repeat(60)}.txt`;
    const entries = untar(
      tarGz([
        { path: 'top/' },
        { path: 'top/install.sh', data: Buffer.from('#!/bin/sh\n'), mode: 0o755 },
        { path: 'top/a.txt', data: Buffer.alloc(513, 'x') },
        { path: long, data: Buffer.from('long') },
      ]),
    );
    expect(entries.map((e) => [e.path, e.type, e.mode.toString(8)])).toEqual([
      ['top/', '5', '755'],
      ['top/install.sh', '0', '755'],
      ['top/a.txt', '0', '644'],
      [long, '0', '644'],
    ]);
    expect(entries[2].data.length).toBe(513);
    expect(entries[3].data.toString()).toBe('long');
  });

  it('is read by the system tar too', () => {
    const tar = spawnSync('tar', ['-tvzf', '-'], { input: tarGz([{ path: 'x/' }, { path: 'x/run.sh', data: Buffer.from('echo'), mode: 0o755 }]) });
    if (tar.error) return; // no tar on this machine
    expect(tar.status).toBe(0);
    expect(tar.stdout.toString()).toMatch(/^-rwxr-xr-x .*x\/run\.sh$/m);
  });
});

describe('systemd unit and install.sh', () => {
  it('run the gateway as its own user with the data folder for it alone', () => {
    expect(unit).toContain('User=logipulse-gateway');
    expect(unit).toContain('ExecStart=/opt/logipulse-gateway/node/bin/node /opt/logipulse-gateway/app/gateway.mjs');
    expect(unit).toContain('Environment=GATEWAY_DATA_DIR=/var/lib/logipulse-gateway');
    expect(unit).toMatch(/^StateDirectory=logipulse-gateway$/m);
    expect(unit).toMatch(/^StateDirectoryMode=0700$/m);
    expect(unit).toMatch(/^Environment=GATEWAY_PORT=@PORT@$/m);
    expect(install).toContain('sed "s/@PORT@/$PORT/"');
  });

  it('stop the gateway with SIGINT and keep the hardening V8 can live with', () => {
    expect(unit).toMatch(/^KillSignal=SIGINT$/m);
    expect(unit).toMatch(/^NoNewPrivileges=yes$/m);
    expect(unit).toMatch(/^ProtectSystem=strict$/m);
    expect(unit).toMatch(/^RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX$/m);
    expect(unit).not.toMatch(/^MemoryDenyWriteExecute=yes/m); // V8's JIT needs W+X pages
    // StartLimitIntervalSec belongs to [Unit] (systemd ignores it under [Service])
    expect(unit.indexOf('StartLimitIntervalSec=0')).toBeLessThan(unit.indexOf('[Service]'));
  });

  it('install the Node.js archive the build pins, for the machine it is on', () => {
    expect(nodeArchiveName('arm64')).toBe(`node-v${NODE_LINUX.version}-linux-arm64.tar.gz`);
    expect(install).toContain('*-linux-arm64.tar.gz) WANT=aarch64');
    expect(install).toContain('*-linux-x64.tar.gz) WANT=x86_64');
    expect(Object.values(NODE_LINUX.sha256).every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(readme('1.2.3', 'arm64')).toMatch(/^Version: 1\.2\.3$/m);
  });

  it('v0.22: write the proxy as JSON the gateway reads, readable by the service user only', () => {
    expect(install).toContain('chmod 0600 "$DATA/proxy.json.tmp"');
    expect(install).toContain('chown $NAME:$NAME "$DATA/proxy.json.tmp"');
    const fn = /^json_escape\(\) \{.*\}$/m.exec(install)?.[0];
    expect(fn).toBeTruthy();
    const tricky = 'http://svc:p\\a"b@proxy:8080';
    // script in a file and the value in the environment: Windows argument quoting would mangle backslashes and quotes
    const tmp = mkdtempSync(join(tmpdir(), 'gw-jsonesc-'));
    try {
      writeFileSync(join(tmp, 't.sh'), `${fn}\nprintf '{"proxy": "%s"}' "$(json_escape "$TRICKY")"\n`);
      const r = spawnSync('sh', [join(tmp, 't.sh')], { env: { ...process.env, TRICKY: tricky } });
      if (r.error) return; // no sh on this machine
      expect(JSON.parse(r.stdout.toString()), r.stderr.toString()).toEqual({ proxy: tricky });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('are valid sh', () => {
    for (const f of ['install.sh', 'uninstall.sh']) {
      const r = spawnSync('sh', ['-n', join(dir, f)]);
      if (r.error) return; // no sh on this machine
      expect(r.status, `${f}: ${r.stderr}`).toBe(0);
    }
  });
});
