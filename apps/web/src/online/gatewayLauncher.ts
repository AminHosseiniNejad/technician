/**
 * v0.14 "Start gateway": a Windows launcher (.cmd) for the PC next to the PLC. It finds the Technician folder and
 * Node.js 22, starts the gateway with a one-time pairing code (GATEWAY_PAIRING) and opens the gateway's local page,
 * where the PLC password is typed (it never passes through Technician). The gateway stays a separate program on the
 * plant side: the API still never talks to a PLC.
 */

/** Characters safe inside a cmd.exe line (no % ! ^ & | < > " ). */
const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'machine';

export function launcherScript(o: { machineName: string; pairingText: string; expiresAt: string; port?: number }): string {
  if (!/^[A-Za-z0-9._-]+$/.test(o.pairingText)) throw new Error('Unexpected characters in the pairing code');
  const port = o.port ?? 8088;
  const name = safe(o.machineName);
  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    `title Technician gateway - ${name}`,
    `rem Technician gateway launcher for "${name}". Created ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    `rem The pairing code inside works once, until ${o.expiresAt.slice(0, 16).replace('T', ' ')} UTC. Later runs just start the gateway.`,
    'rem The gateway only reads the PLC. Close this window (or press Ctrl+C) to stop it.',
    '',
    `set "GATEWAY_PAIRING=${o.pairingText}"`,
    '',
    'rem 1. The Technician folder: TECHNICIAN_DIR, this file\'s folder, a "technician" folder beside it, or ask.',
    'if not defined TECHNICIAN_DIR if exist "%~dp0apps\\gateway\\package.json" set "TECHNICIAN_DIR=%~dp0"',
    'if not defined TECHNICIAN_DIR if exist "%~dp0technician\\apps\\gateway\\package.json" set "TECHNICIAN_DIR=%~dp0technician"',
    'if not defined TECHNICIAN_DIR if exist "%USERPROFILE%\\technician\\apps\\gateway\\package.json" set "TECHNICIAN_DIR=%USERPROFILE%\\technician"',
    ':askdir',
    'if not defined TECHNICIAN_DIR set /p "TECHNICIAN_DIR=Technician folder (the one with apps\\gateway): "',
    'if not exist "%TECHNICIAN_DIR%\\apps\\gateway\\package.json" (',
    '  echo Not a Technician folder: "%TECHNICIAN_DIR%"',
    '  set "TECHNICIAN_DIR="',
    '  goto askdir',
    ')',
    '',
    'rem 2. Node.js 22: on PATH, or a portable copy in %USERPROFILE%\\tools\\node-v22*',
    'where node >nul 2>nul',
    'if errorlevel 1 for /d %%D in ("%USERPROFILE%\\tools\\node-v22*") do if exist "%%D\\node.exe" set "PATH=%%D;%PATH%"',
    'where node >nul 2>nul',
    'if errorlevel 1 (',
    '  echo Node.js 22 was not found. Install it, or unpack the portable zip into %USERPROFILE%\\tools.',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'cd /d "%TECHNICIAN_DIR%"',
    'if not exist "node_modules" (',
    '  echo Installing the gateway\'s packages once ...',
    '  call npm install --no-audit --no-fund',
    ')',
    '',
    'rem 3. Open the gateway\'s page a few seconds after the start (enter the PLC password there).',
    `start "" /min cmd /c "timeout /t 8 /nobreak >nul & start http://127.0.0.1:${port}/"`,
    'call npm run gateway',
    'pause',
    '',
  ];
  return lines.join('\r\n');
}

export function downloadText(fileName: string, text: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
