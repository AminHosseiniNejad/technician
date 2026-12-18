/**
 * Tests for tools/tia-export/Export-ToTechnician.ps1 without TIA Portal: script syntax under Windows PowerShell 5.1,
 * the read-only guarantee (no save/compile/online/download/delete calls), -FromFolder packaging, upload against
 * a fake Technician server and the watch loop. The Openness part needs TIA Portal and is tested with -SelfTest
 * on the engineering PC.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExportManifest } from '@technician/api-contract';
import { parseExport, type InputFile } from '@technician/parser';

const SCRIPT = fileURLToPath(new URL('../Export-ToTechnician.ps1', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../../fixtures/tia/conveyor-pump-line/', import.meta.url));
const isWindows = process.platform === 'win32';

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run the script with Windows PowerShell 5.1 (async, so a fake server in this process can answer). */
function runScript(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args], {
      env: { ...process.env, TECHNICIAN_UPLOAD_TOKEN: '', ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function runPowerShell(command: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function loadFolder(dir: string, root = dir): InputFile[] {
  const out: InputFile[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...loadFolder(full, root));
    else out.push({ path: relative(root, full).replace(/\\/g, '/'), data: readFileSync(full) });
  }
  return out;
}

function zipIn(dir: string): string {
  const zips = readdirSync(dir).filter((f) => f.endsWith('.zip'));
  expect(zips).toHaveLength(1);
  return join(dir, zips[0]!);
}

// each test starts Windows PowerShell 5.1, which takes well over 30 s while the full suite runs in parallel
describe.skipIf(!isWindows)('TIA export helper (Export-ToTechnician.ps1)', { timeout: 120_000 }, () => {
  let work: string;
  let fixtureCopy: string;

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'tia-export-test-'));
    fixtureCopy = join(work, 'Line 1 export');
    cpSync(FIXTURE, fixtureCopy, { recursive: true });
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('parses without errors under Windows PowerShell 5.1 and is saved as UTF-8 with BOM', async () => {
    const path = SCRIPT.replace(/'/g, "''");
    const r = await runPowerShell(
      `$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path}',[ref]$t,[ref]$e);` +
        `"PSVER=$($PSVersionTable.PSVersion.Major)";"ERRORS=$($e.Count)";$e | ForEach-Object { $_.Message }`,
    );
    expect(r.stdout).toContain('PSVER=5');
    expect(r.stdout).toContain('ERRORS=0');
    const bytes = readFileSync(SCRIPT);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('has comment-based help', async () => {
    const r = await runPowerShell(`Get-Help '${SCRIPT.replace(/'/g, "''")}' -Full | Out-String -Width 200`);
    expect(r.stdout).toContain('SYNOPSIS');
    expect(r.stdout).toMatch(/-WatchFolder/);
    expect(r.stdout.replace(/\s+/g, ' ')).toContain('NOT YET BEEN RUN AGAINST TIA PORTAL');
  });

  it('never saves, compiles, goes online, downloads or deletes engineering objects', () => {
    const raw = readFileSync(SCRIPT, 'utf8');
    // v0.8: the one allowed .Save( writes a System.Drawing bitmap (EMF -> PNG rendering of an HMI picture) to a file,
    // only inside Convert-MetafileToPng; it never touches the project.
    const BITMAP_SAVE = '$bmp.Save($Target, [System.Drawing.Imaging.ImageFormat]::Png)';
    expect(raw.split(BITMAP_SAVE)).toHaveLength(2);
    const fn = /function Convert-MetafileToPng \{[\s\S]*?\n\}/.exec(raw)?.[0] ?? '';
    expect(fn).toContain(BITMAP_SAVE);
    expect(fn).not.toMatch(/\$Project|\$Ctx|Engineering/);
    const text = raw.replace(BITMAP_SAVE, '');
    const forbidden: [string, RegExp][] = [
      ['Save', /\.Save\s*\(/i],
      ['SaveAs', /\.SaveAs\s*\(/i],
      ['Compile', /\.Compile\s*\(/i],
      ['ICompilable', /ICompilable/i],
      ['GoOnline', /GoOnline/i],
      ['OnlineProvider', /OnlineProvider/i],
      ['Download', /\.Download\s*\(/i],
      ['DownloadProvider', /DownloadProvider/i],
      ['Upload from PLC', /UploadProvider/i],
      // Deleting engineering objects ($block.Delete(), $project.Delete()). Temp folders use Remove-Item.
      ['Delete', /\.Delete\s*\(/i],
      ['Import (writes into the project)', /\.Import\s*\(/i],
      ['Create in project', /\.(CreateFrom|CreateInstanceDB|GenerateBlocksFromSource)\s*\(/i],
    ];
    for (const [name, re] of forbidden) expect(re.test(text), `${name} must not appear`).toBe(false);
    // The calls it does need are there.
    expect(text).toMatch(/\.Export\(\(New-Object System\.IO\.FileInfo/);
    expect(text).toMatch(/\.Close\(\)/);
    expect(text).toContain('MakeGenericMethod');
    expect(text).toContain('WithoutUserInterface');
    // v0.7 HMI export reads through the HmiTarget folders and only exports.
    expect(text).toContain('Siemens.Engineering.Hmi.HmiTarget');
    expect(text).toMatch(/ScreenFolder 'Screens'/);
  });

  it('calls only methods named Export through reflection (picture export)', () => {
    const raw = readFileSync(SCRIPT, 'utf8');
    const invokes = raw.match(/\.Invoke\(/g) ?? [];
    // GetService<T> via MakeGenericMethod, and the picture export
    expect(invokes).toHaveLength(2);
    expect(raw).toContain('$method.MakeGenericMethod($type).Invoke($Object, $null)');
    const fn = /function Invoke-GraphicExport \{[\s\S]*?\n\}/.exec(raw)?.[0] ?? '';
    expect(fn).toContain("Where-Object { $_.Name -ceq 'Export' }");
    expect(fn).toContain('[void]$m.Invoke($obj, [object[]]$callArgs.ToArray())');
  });

  it('exports a picture through whichever Export signature TIA offers', async () => {
    const raw = readFileSync(SCRIPT, 'utf8');
    const fn = /function Invoke-GraphicExport \{[\s\S]*?\n\}/.exec(raw)?.[0] ?? '';
    expect(fn).not.toBe('');
    const dir = join(work, 'gfx-reflection');
    mkdirSync(dir, { recursive: true });
    const cs = `
namespace Siemens.Engineering { [System.Flags] public enum ExportOptions { None = 0, WithDefaults = 1 } }
namespace Fakes {
  using System.IO;
  public class FileGraphic {
    public int Deleted;
    public void Delete() { Deleted++; }
    public System.Collections.Generic.IList<FileInfo> Export(FileInfo path, Siemens.Engineering.ExportOptions o) {
      File.WriteAllText(path.FullName, "<Graphic/>");
      File.WriteAllBytes(Path.Combine(path.DirectoryName, "Graphic_6.en-US.png"), new byte[] { 137, 80, 78, 71 });
      return new System.Collections.Generic.List<FileInfo> { path };
    }
  }
  public class DirGraphic { public void Export(DirectoryInfo d) { File.WriteAllBytes(Path.Combine(d.FullName, "pic.png"), new byte[] { 1 }); } }
  public class FailGraphic { public void Export(FileInfo f, Siemens.Engineering.ExportOptions o) { throw new System.InvalidOperationException("graphic is locked"); } }
  public class NoFitGraphic { public void Export(string s) { } public void Delete() { } }
}`;
    const ps1 = join(dir, 'run.ps1');
    writeFileSync(
      ps1,
      [
        `Add-Type -TypeDefinition @'\n${cs}\n'@`,
        'function Write-Log { param($m, $l) }',
        fn,
        "$opts = [Siemens.Engineering.ExportOptions]::WithDefaults",
        `$root = '${dir.replace(/'/g, "''")}'`,
        'function Test-One($name, $g) {',
        "  $d = Join-Path $root $name; New-Item -ItemType Directory -Path $d -Force | Out-Null",
        "  try { Invoke-GraphicExport -Graphic $g -Dir $d -BaseName 'Graphic_6' -Options $opts; $r = 'ok' } catch { $r = 'error: ' + $_.Exception.Message }",
        "  $files = @(Get-ChildItem -LiteralPath $d -File | Sort-Object Name | ForEach-Object { $_.Name }) -join ','",
        "  Write-Output \"$name|$r|$files\"",
        '}',
        '$fg = New-Object Fakes.FileGraphic',
        "Test-One 'file' $fg",
        "Test-One 'dir' (New-Object Fakes.DirGraphic)",
        "Test-One 'fail' (New-Object Fakes.FailGraphic)",
        "Test-One 'nofit' (New-Object Fakes.NoFitGraphic)",
        'Write-Output "deleted|$($fg.Deleted)"',
      ].join('\n'),
      'utf8',
    );
    const r = await runPowerShell(`& '${ps1.replace(/'/g, "''")}'`);
    expect(r.code, r.stderr).toBe(0);
    const lines = Object.fromEntries(r.stdout.trim().split(/\r?\n/).map((l) => [l.split('|')[0], l]));
    expect(lines.file).toBe('file|ok|Graphic_6.en-US.png,Graphic_6.xml');
    expect(lines.dir).toBe('dir|ok|pic.png');
    expect(lines.fail).toContain('error: Export failed:');
    expect(lines.fail).toContain('graphic is locked');
    expect(lines.nofit).toContain('no Export method with parameters this script can fill');
    expect(lines.nofit).toContain('Void Export(System.String)');
    expect(lines.deleted).toBe('deleted|0');
  });

  it('-FromFolder -NoUpload packages the export with folder layout and manifest.json', async () => {
    const out = join(work, 'out-folder');
    const r = await runScript(['-FromFolder', fixtureCopy, '-NoUpload', '-OutDir', out]);
    expect(r.code, r.stdout + r.stderr).toBe(0);

    const entries = unzipSync(new Uint8Array(readFileSync(zipIn(out))));
    const names = Object.keys(entries).sort();
    const fixtureFiles = loadFolder(FIXTURE);
    expect(names).toEqual([...fixtureFiles.map((f) => f.path), 'manifest.json'].sort());
    expect(names.every((n) => !n.includes('\\'))).toBe(true);
    expect(names).toContain('PLC_1/Program blocks/Main.xml');
    expect(names).toContain('Hardware/conveyor-pump-line.aml');

    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json'])) as ExportManifest;
    expect(manifest.tool).toBe('technician-tia-export');
    expect(manifest.toolVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.tiaVersion).toBe('V18');
    expect(manifest.project).toBe('Line 1 export');
    expect(Number.isNaN(Date.parse(manifest.exportedAt))).toBe(false);
    expect(manifest.hardware).toBe(true);
    expect(Array.isArray(manifest.skipped)).toBe(true);
    expect(manifest.plcs).toHaveLength(1);
    const xmlUnder = (dir: string) => fixtureFiles.filter((f) => f.path.startsWith(`PLC_1/${dir}/`)).length;
    expect(manifest.plcs[0]).toEqual({ name: 'PLC_1', blocks: xmlUnder('Program blocks'), types: xmlUnder('PLC data types'), tagTables: xmlUnder('PLC tags') });

    // v0.7: the HMI device folder keeps its layout; manifest.json lists it in the extra "hmis" field.
    expect(names).toContain('HMI_1/Screens/Start.xml');
    expect(names).toContain('HMI_1/Screens/Process/Pump.xml');
    expect(names).toContain('HMI_1/Templates/Template_1.xml');
    expect(names).toContain('HMI_1/HMI tags/Default tag table.xml');
    expect(names).toContain('HMI_1/Connections/HMI_Connection_1.xml');
    const hmis = (manifest as ExportManifest & { hmis: unknown[] }).hmis;
    expect(hmis).toEqual([{ name: 'HMI_1', screens: 3, tagTables: 1 }]);

    // The zip parses like the original folder.
    const fromZip = parseExport(Object.entries(entries).filter(([n]) => n !== 'manifest.json').map(([path, data]) => ({ path, data })));
    const fromFixture = parseExport(fixtureFiles);
    expect(fromZip.blocks.length).toBeGreaterThan(0);
    expect(fromZip.blocks.length).toBe(fromFixture.blocks.length);
    expect(fromZip.blocks.map((b) => b.id)).toEqual(fromFixture.blocks.map((b) => b.id));
    expect(fromZip.hmi?.map((d) => `${d.name}:${d.screens.length}:${d.tags.length}`)).toEqual(['HMI_1:4:14']);
    expect(readFileSync(join(out, 'export.log'), 'utf8')).toContain('Packaged');
  });

  it('-NoHmi leaves HMI device folders out of the zip and the manifest', async () => {
    const out = join(work, 'out-nohmi');
    const r = await runScript(['-FromFolder', fixtureCopy, '-NoUpload', '-NoHmi', '-OutDir', out]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const entries = unzipSync(new Uint8Array(readFileSync(zipIn(out))));
    const names = Object.keys(entries);
    expect(names.some((n) => n.startsWith('HMI_1/'))).toBe(false);
    expect(names).toContain('PLC_1/Program blocks/Main.xml');
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json'])) as ExportManifest & { hmis: unknown[] };
    expect(manifest.hmis).toEqual([]);
    expect(manifest.plcs).toHaveLength(1);
    expect(manifest.tiaVersion).toBe('V18');
  });

  it('refuses to run without a source or without upload settings', async () => {
    expect((await runScript(['-NoUpload', '-OutDir', join(work, 'out-nosrc')])).code).toBe(1);
    const r = await runScript(['-FromFolder', fixtureCopy, '-OutDir', join(work, 'out-nourl')]);
    expect(r.code).toBe(1);
    expect(r.stderr + r.stdout).toContain('-ApiUrl');
  });

  it('-SelfTest without TIA Portal reports what is missing and exits 1', async () => {
    const r = await runScript(['-SelfTest', '-OutDir', join(work, 'out-selftest')]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/\[(PASS|FAIL)\] 64-bit PowerShell/);
    expect(r.stdout).toContain('Openness');
  });

  describe('upload', () => {
    interface Received {
      auth?: string;
      url?: string;
      fields: Record<string, string>;
      file?: { name: string; size: number; entries: string[] };
    }
    let server: Server;
    let base: string;
    let answer: { status: number; body: unknown } = { status: 201, body: {} };
    let received: Received = { fields: {} };

    const readBody = (req: IncomingMessage) =>
      new Promise<Buffer>((resolve) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
      });

    beforeAll(async () => {
      server = createServer(async (req, res) => {
        const body = await readBody(req);
        received = { auth: req.headers.authorization, url: req.url, fields: {} };
        const form = await new Request('http://local/', { method: 'POST', headers: { 'content-type': req.headers['content-type'] ?? '' }, body }).formData();
        for (const [k, v] of form.entries()) {
          if (typeof v === 'string') received.fields[k] = v;
          else {
            const data = new Uint8Array(await v.arrayBuffer());
            received.file = { name: k, size: data.length, entries: Object.keys(unzipSync(data)) };
          }
        }
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answer.body));
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    const TOKEN = 'tok_secret_123456';

    it('201: sends Bearer token and the multipart fields, exits 0, never prints the token', async () => {
      answer = { status: 201, body: { id: 'v1', seq: 4 } };
      const out = join(work, 'out-201');
      const r = await runScript(
        ['-FromFolder', fixtureCopy, '-OutDir', out, '-ApiUrl', base + '/', '-MachineId', 'm 1', '-Label', 'Linje 1 – ändring', '-ConfirmOnline', '-Force'],
        { TECHNICIAN_UPLOAD_TOKEN: TOKEN },
      );
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(received.url).toBe('/api/machines/m%201/versions');
      expect(received.auth).toBe(`Bearer ${TOKEN}`);
      expect(received.fields.label).toBe('Linje 1 – ändring');
      expect(received.fields.source).toBe('tia-export-helper');
      expect(received.fields.confirmOnline).toBe('1');
      const manifest = JSON.parse(received.fields.manifest!) as ExportManifest;
      expect(manifest.tool).toBe('technician-tia-export');
      expect(received.file?.name).toBe('file');
      expect(received.file?.entries).toContain('PLC_1/Program blocks/Main.xml');
      expect(received.file?.entries).toContain('manifest.json');
      expect(r.stdout).toContain('version 4');
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
      expect(readFileSync(join(out, 'export.log'), 'utf8')).not.toContain(TOKEN);
    });

    it('409 duplicate: "no change since version X", exit 0', async () => {
      answer = { status: 409, body: { error: 'conflict', message: 'This export is already stored as version 3' } };
      const r = await runScript(['-FromFolder', fixtureCopy, '-OutDir', join(work, 'out-409'), '-ApiUrl', base, '-MachineId', 'm1', '-Token', TOKEN]);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain('No change since version 3');
      expect(received.fields.confirmOnline).toBeUndefined();
      expect(received.fields.label).toMatch(/^Line 1 export \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    it('401: token problem, exit 3', async () => {
      answer = { status: 401, body: { error: 'unauthorized', message: 'Invalid token' } };
      const r = await runScript(['-FromFolder', fixtureCopy, '-OutDir', join(work, 'out-401'), '-ApiUrl', base, '-MachineId', 'm1', '-Token', TOKEN]);
      expect(r.code).toBe(3);
      expect(r.stderr + r.stdout).toMatch(/token/i);
    });

    it('500: other error, exit 2', async () => {
      answer = { status: 500, body: { error: 'internal', message: 'Internal error' } };
      const r = await runScript(['-FromFolder', fixtureCopy, '-OutDir', join(work, 'out-500'), '-ApiUrl', base, '-MachineId', 'm1', '-Token', TOKEN]);
      expect(r.code).toBe(2);
    });
  });

  it('-WatchFolder processes a new export once, not again, and again after it changes', async () => {
    const watch = join(work, 'watch');
    mkdirSync(watch);
    cpSync(FIXTURE, join(watch, 'export-a'), { recursive: true });
    writeFileSync(join(watch, 'unrelated.txt'), 'x');
    const state = join(work, 'watch-state.json');
    const args = ['-WatchFolder', watch, '-Pattern', 'export-*', '-WatchOnce', '-SettleSeconds', '0', '-NoUpload', '-StateFile', state, '-OutDir', join(work, 'out-watch')];

    const first = await runScript(args);
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(first.stdout).toContain('processed 1 item(s)');
    const saved = JSON.parse(readFileSync(state, 'utf8').replace(/^﻿/, '')) as Record<string, { status: string }>;
    expect(Object.values(saved).map((s) => s.status)).toEqual(['done']);

    const second = await runScript(args);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('processed 0 item(s)');

    writeFileSync(join(watch, 'export-a', 'PLC_1', 'PLC tags', 'Extra.xml'), readFileSync(join(FIXTURE, 'PLC_1', 'PLC tags', 'Machine IO.xml')));
    const third = await runScript(args);
    expect(third.stdout).toContain('processed 1 item(s)');
  });
});
