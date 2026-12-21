/**
 * v0.19 gateway installer: the bundled gateway starts on its own (no repository, no node_modules), the third-party
 * notices cover what is bundled, and the service definition, the Inno Setup script and the web app's launcher agree
 * on the service, the data folder and its permissions. Installing the service needs an administrator: that part is
 * checked by hand with the built installer (see README.md).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundleGateway, findIscc, SERVICE_ID, thirdPartyNotices } from '../build';
import { readProxyFile } from '../../../apps/gateway/src/proxy';

const dir = fileURLToPath(new URL('..', import.meta.url));
const xml = readFileSync(join(dir, 'service.xml'), 'utf8');
const iss = readFileSync(join(dir, 'gateway.iss'), 'utf8');
// the web app's launcher (read as text: it is browser code; its behaviour is tested in apps/web)
const launcher = readFileSync(join(dir, '../../apps/web/src/online/gatewayLauncher.ts'), 'utf8');

describe('gateway bundle', () => {
  let tmp: string;
  let bundle: { outfile: string; inputs: string[] };
  let child: ChildProcess | undefined;

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'tech-gwinst-'));
    // a folder of its own: no node_modules above it can help the bundle
    bundle = await bundleGateway(join(tmp, 'app'));
  });
  afterAll(async () => {
    // Windows keeps the folder locked while the process (its working directory) is still exiting
    if (child && child.exitCode === null) await new Promise((r) => (child!.once('exit', r), child!.kill()));
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('starts in first-run mode with only node and the one file', async () => {
    child = spawn(process.execPath, [bundle.outfile], {
      cwd: join(tmp, 'app'),
      env: { SystemRoot: process.env.SystemRoot, GATEWAY_DATA_DIR: join(tmp, 'data'), GATEWAY_PORT: '0' },
    });
    const port = await new Promise<number>((resolve, reject) => {
      let out = '';
      const t = setTimeout(() => reject(new Error(`no status page in time:\n${out}`)), 20000);
      child!.stdout!.on('data', (d) => {
        out += d;
        const m = /status page\s+http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
      child!.stderr!.on('data', (d) => (out += d));
      child!.on('exit', (code) => reject(new Error(`exited ${code}:\n${out}`)));
    });
    const page = await (await fetch(`http://127.0.0.1:${port}/setup`)).text();
    expect(page).toContain('id="pairing"');
    // the launcher's #pair=<code> is only filled in, never sent by itself
    expect(page).toContain('#pair=');
    expect(page).toContain('pairtarget');
    expect(await (await fetch(`http://127.0.0.1:${port}/setup.json`)).json()).toMatchObject({ mode: 'unpaired' });
  });

  it('lists every bundled npm package with its licence text', () => {
    const notices = thirdPartyNotices(bundle.inputs);
    expect(notices).toMatch(/^node-opcua-client \d+\.\d+\.\d+ \(MIT\)$/m);
    expect(notices).not.toMatch(/\(not stated\)/);
    const count = Number(/: (\d+) npm packages/.exec(notices)?.[1]);
    expect(count).toBeGreaterThan(20);
    expect(notices.split('='.repeat(78)).length).toBe(1 + 2 * count);
  });
});

describe('service definition and installer script', () => {
  it('run the gateway as LocalService from the install folder, data in ProgramData', () => {
    expect(xml).toContain(`<id>${SERVICE_ID}</id>`);
    expect(iss).toContain(`#define ServiceId "${SERVICE_ID}"`);
    expect(xml).toMatch(/<serviceaccount>\s*<domain>NT AUTHORITY<\/domain>\s*<user>LocalService<\/user>\s*<\/serviceaccount>/);
    expect(xml).toContain('<executable>%BASE%\\node\\node.exe</executable>');
    expect(xml).toContain('<arguments>"%BASE%\\app\\gateway.mjs"</arguments>');
    const dataDir = /#define DataDirName "([^"]+)"/.exec(iss)?.[1];
    expect(xml).toContain(`<env name="GATEWAY_DATA_DIR" value="%ProgramData%\\${dataDir}"/>`);
    expect(xml).toContain(`<logpath>%ProgramData%\\${dataDir}\\logs</logpath>`);
    expect(xml).toMatch(/<onfailure action="restart"/);
  });

  it('fill in the port and lock the data folder to SYSTEM, Administrators and the service', () => {
    expect(xml).toContain('<env name="GATEWAY_PORT" value="@PORT@"/>');
    expect(iss).toContain("StringChangeEx(S, '@PORT@', ChosenPort(), True);");
    // SIDs: SYSTEM, Administrators, LocalService; inherited rights (Users can read ProgramData) removed
    expect(iss).toContain('/inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M');
    expect(iss).toMatch(/RunLogged\(ServiceExe\(\), 'uninstall'\)/);
  });

  it('v0.22: save the proxy in the locked data folder, where the gateway reads it', () => {
    expect(iss).toContain("Result := DataDir() + '\\proxy.json';");
    // written after the folder is locked, so the file inherits its rights
    expect(iss).toMatch(/ProtectDataDir\(\);\s*\{[^}]*\}\s*SaveProxySetting\(\);/);
    expect(iss).toContain('SaveStringsToUTF8File(ProxyFile(), Lines, False)');
    expect(iss).toContain("CmdParam('PROXY', SavedProxyValue('proxy'))");
    // what the installer writes (UTF-8 with a byte-order mark, escaped) is what the gateway reads
    const tmp = mkdtempSync(join(tmpdir(), 'gw-proxyjson-'));
    try {
      writeFileSync(join(tmp, 'proxy.json'), '\uFEFF{\r\n  "proxy": "http://svc:p\\\\a\\"b@proxy:8080",\r\n  "noProxy": ".plant.local"\r\n}\r\n');
      expect(readProxyFile(tmp)).toEqual({ proxy: 'http://svc:p\\a"b@proxy:8080', noProxy: '.plant.local' });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('match the launcher downloaded from LogiPulse', () => {
    expect(launcher).toContain(`'sc query ${SERVICE_ID} >nul 2>nul'`);
    expect(launcher).toContain(`%ProgramFiles%\\\\${/#define AppName "([^"]+)"/.exec(iss)?.[1]}\\\\port.txt`);
    expect(iss).toContain("SaveStringToFile(ExpandConstant('{app}\\port.txt')");
  });
});

describe('findIscc', () => {
  it('takes ISCC, then a portable copy in %USERPROFILE%\\tools', () => {
    const home = mkdtempSync(join(tmpdir(), 'tech-iscc-'));
    try {
      mkdirSync(join(home, 'tools/innosetup-7.1.1'), { recursive: true });
      const portable = join(home, 'tools/innosetup-7.1.1/ISCC.exe');
      writeFileSync(portable, '');
      expect(findIscc({ USERPROFILE: home })).toBe(portable);
      writeFileSync(join(home, 'own.exe'), '');
      expect(findIscc({ USERPROFILE: home, ISCC: join(home, 'own.exe') })).toBe(join(home, 'own.exe'));
      expect(findIscc({ USERPROFILE: join(home, 'none') })).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
