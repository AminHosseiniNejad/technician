import { describe, expect, it } from 'vitest';
import { launcherScript } from './online/gatewayLauncher';

describe('gateway launcher (v0.14)', () => {
  const base = { machineName: 'Linje 1 & "test" %PATH%', pairingText: 'tpair1.aHR0cDovL2xvY2FsaG9zdDozMDAx.tpc_abc-_123', expiresAt: '2026-12-17T22:15:00.000Z' };

  it('is a CRLF cmd script that pairs once and starts the gateway', () => {
    const s = launcherScript(base);
    expect(s.startsWith('@echo off\r\n')).toBe(true);
    expect(s).toContain('set "GATEWAY_PAIRING=tpair1.aHR0cDovL2xvY2FsaG9zdDozMDAx.tpc_abc-_123"');
    expect(s).toContain('call npm run gateway');
    expect(s).toContain('http://127.0.0.1:8088/');
    expect(s.split('\r\n').every((l) => !l.includes('\n'))).toBe(true);
  });

  it('keeps cmd.exe special characters out of the machine name', () => {
    const s = launcherScript(base);
    expect(s).toContain('title LogiPulse gateway - Linje 1  test PATH');
    expect(s).not.toMatch(/Linje 1 &|"test"|%PATH% |%PATH%\.$/m);
  });

  it('hands the code to an installed gateway service through its setup page (v0.19)', () => {
    const lines = launcherScript(base).split('\r\n');
    const query = lines.indexOf('sc query LogiPulseGateway >nul 2>nul');
    expect(query).toBeGreaterThan(0);
    // checked before looking for a Tagzon folder or Node.js
    expect(query).toBeLessThan(lines.findIndex((l) => l.includes('TAGZON_DIR')));
    expect(lines).toContain('  start "" "http://127.0.0.1:%GWPORT%/setup#pair=tpair1.aHR0cDovL2xvY2FsaG9zdDozMDAx.tpc_abc-_123"');
    expect(launcherScript({ ...base, port: 9090 })).toContain('set "GWPORT=9090"');
  });

  it('refuses a pairing text with unexpected characters', () => {
    expect(() => launcherScript({ ...base, pairingText: 'tpair1.x & del *' })).toThrow();
  });
});
