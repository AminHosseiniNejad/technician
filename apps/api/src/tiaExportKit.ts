/**
 * v0.14 TIA export kit: one zip for the engineering PC with the export helper (tools/tia-export/Export-ToTechnician.ps1),
 * a launcher (Start-TIA-Export.cmd) preset with this server's address, the machine id and a fresh upload token, and a
 * short read-me. The helper runs where TIA Portal and its Openness option are (Windows, the user's session): it cannot
 * run in this server's container. It only reads the TIA project and uploads a new program version; it never touches
 * the PLC.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Next to the bundled main.js (copied by build.mjs), or in the repo when running from source. */
const CANDIDATES = [path.join(here, 'tia-export', 'Export-ToTechnician.ps1'), path.join(here, '..', '..', '..', 'tools', 'tia-export', 'Export-ToTechnician.ps1')];

export function helperScript(): Buffer {
  for (const p of CANDIDATES) if (fs.existsSync(p)) return fs.readFileSync(p);
  throw new Error('Export-ToTechnician.ps1 is not part of this installation');
}

/** Only addresses that are safe to write into a cmd.exe line. */
export const SAFE_URL = /^https?:\/\/[A-Za-z0-9.\-:[\]]+(\/[A-Za-z0-9._\-/]*)?$/;

export function launcher(o: { apiUrl: string; machineId: string; machineName: string; token: string; createdAt: string }): string {
  if (!SAFE_URL.test(o.apiUrl)) throw new Error('PUBLIC_BASE_URL cannot be written into the launcher');
  if (!/^[0-9a-f-]{36}$/.test(o.machineId) || !/^tup_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/.test(o.token)) throw new Error('Unexpected id or token');
  const name = o.machineName.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'machine';
  const ps = 'set "PS=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"';
  const run = `"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Export-ToTechnician.ps1" -ApiUrl "${o.apiUrl}" -MachineId ${o.machineId}`;
  return [
    '@echo off',
    'setlocal EnableExtensions',
    `title Technician TIA export - ${name}`,
    `rem Technician TIA Portal export for "${name}". Created ${o.createdAt.slice(0, 16).replace('T', ' ')} UTC.`,
    'rem The upload token below can only upload program versions for this one machine. Revoke it in Technician',
    'rem (Versions -> Upload tokens) when the kit is no longer needed, and do not pass this file on.',
    'rem The helper only reads the TIA project: it never saves, compiles, goes online or downloads to a PLC.',
    '',
    `set "TECHNICIAN_UPLOAD_TOKEN=${o.token}"`,
    ps,
    'if exist "%SystemRoot%\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe" set "PS=%SystemRoot%\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe"',
    'cd /d "%~dp0"',
    '',
    ':menu',
    'echo.',
    `echo  Technician TIA export for ${name}`,
    'echo  1  Export the project open in TIA Portal (it stays open and unchanged)',
    'echo  2  Export a project file or archive (.ap20 / .zap20 ...)',
    'echo  3  Export a folder of exported files (no TIA Portal needed)',
    'echo  4  Check this PC only (self-test, nothing is exported)',
    'echo  5  Quit',
    'choice /c 12345 /n /m "Choose 1-5: "',
    'if errorlevel 5 exit /b 0',
    'if errorlevel 4 goto selftest',
    'if errorlevel 3 goto folder',
    'if errorlevel 2 goto project',
    '',
    `${run} -Attach`,
    'goto done',
    '',
    ':project',
    'set "SRC="',
    'set /p "SRC=Project file or archive (drag it here): "',
    'if not defined SRC goto menu',
    'set "SRC=%SRC:"=%"',
    `${run} -ProjectPath "%SRC%"`,
    'goto done',
    '',
    ':folder',
    'set "SRC="',
    'set /p "SRC=Export folder or .zip (drag it here): "',
    'if not defined SRC goto menu',
    'set "SRC=%SRC:"=%"',
    `${run} -FromFolder "%SRC%"`,
    'goto done',
    '',
    ':selftest',
    `"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Export-ToTechnician.ps1" -SelfTest -ApiUrl "${o.apiUrl}"`,
    '',
    ':done',
    'echo.',
    'if errorlevel 3 (echo Upload token refused: create a new kit in Technician.) else if errorlevel 2 (echo Upload failed: is Technician reachable from this PC?) else if errorlevel 1 (echo Export failed: see export.log in the output folder.) else (echo Done.)',
    'pause',
    'goto menu',
    '',
  ].join('\r\n');
}

const README = (apiUrl: string, name: string) =>
  [
    `Technician TIA Portal export kit for "${name}"`,
    '',
    'Unzip this folder on the engineering PC (where TIA Portal V18-V20 with the Openness option is installed)',
    'and double-click Start-TIA-Export.cmd. It exports the PLC program blocks, PLC data types and tag tables,',
    'the hardware configuration (AML) and WinCC Comfort/Advanced HMI screens, and uploads them to',
    `${apiUrl} as a new program version of this machine.`,
    '',
    'Before the first run:',
    '  - Your Windows user must be in the local group "Siemens TIA Openness" (sign out and in after adding).',
    '  - The first time, TIA Portal asks to allow Openness access: choose "Yes to all".',
    '  - Run option 4 (self-test) once to check the PC.',
    '',
    'The helper only reads the project. It never saves, compiles, goes online, or downloads to or uploads from',
    'a PLC. Know-how protected blocks are skipped. The output (files, zip, export.log) is written to a new',
    'folder under %TEMP%\\technician-tia-export.',
    '',
    'Start-TIA-Export.cmd contains an upload token for this one machine. Keep the kit on the engineering PC,',
    'and revoke the token in Technician (Versions -> Upload tokens) when the kit is no longer needed.',
    '',
    'More options (watch folder for octoplant, labels, -NoHmi): Get-Help .\\Export-ToTechnician.ps1 -Full',
    '',
  ].join('\r\n');

export function buildKit(o: { apiUrl: string; machineId: string; machineName: string; token: string; createdAt: string }): Uint8Array {
  return zipSync(
    {
      'Technician-TIA-export': {
        'Export-ToTechnician.ps1': new Uint8Array(helperScript()),
        'Start-TIA-Export.cmd': strToU8(launcher(o)),
        'README.txt': strToU8(README(o.apiUrl, o.machineName)),
      },
    },
    { level: 6 },
  );
}
