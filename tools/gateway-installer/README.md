# LogiPulse Gateway installer (Windows)

One `setup.exe` that installs the gateway as a Windows service on the PC next to the PLC. The plant PC needs no
Node.js, npm or repository, and no VPN: the gateway only opens outbound connections (read-only to the PLC, HTTPS
to LogiPulse). Its local page listens on 127.0.0.1 only, so no firewall rule is needed.

## Build (LogiPulse PC)

```sh
npm run gateway:installer                 # dist/gateway-installer/LogiPulseGateway-Setup-<version>.exe
npm run gateway:installer -- --stage-only # only the files (dist/gateway-installer/stage), no Inno Setup needed
```

Needs Node.js 22+ on Windows (its `node.exe` is shipped, so the build's Node is what customers run) and Inno Setup
6.3+ (`ISCC.exe`): found through `ISCC=<path>`, a portable copy in `%USERPROFILE%\tools\innosetup*`, or a normal
install. WinSW 2.15.0 is downloaded once into `.cache/` and checked against the SHA-256 pinned in `build.ts`.

| File | What |
| --- | --- |
| `build.ts` | bundles `apps/gateway` into `app/gateway.mjs` (esbuild), copies `node.exe`, fetches WinSW, writes the third-party notices, runs ISCC |
| `service.xml` | WinSW service definition (installed as `LogiPulseGateway.xml`) |
| `gateway.iss` | Inno Setup script |

## What the installer does

- `C:\Program Files\LogiPulse Gateway\`: `node\node.exe`, `app\gateway.mjs`, `LogiPulseGateway.exe` (WinSW) and
  `.xml`, `port.txt`, `licences\`.
- `C:\ProgramData\LogiPulse Gateway\`: pairing and PLC passwords (`gateway.json`), buffer, OPC UA certificates,
  `logs\`. Inherited rights are removed: only SYSTEM, Administrators and the service can open it.
- Service `LogiPulseGateway`, account **NT AUTHORITY\LocalService** (no admin rights), automatic (delayed) start,
  restart after a crash (10 s / 30 s / 60 s). Stopping sends Ctrl+C, so the gateway closes the PLC session cleanly.
- Asks for the status page port (default 8088). Silent: `LogiPulseGateway-Setup-<v>.exe /VERYSILENT /SUPPRESSMSGBOXES /PORT=8088`.
- v0.22: asks for an optional **proxy** (and hosts that bypass it) and writes `proxy.json` into the protected data
  folder; an upgrade shows the saved values. Silent: `/PROXY=http://proxy.plant.local:8080 /NOPROXY=.plant.local`,
  `/PROXY=none` removes it. See "Proxy" below.
- Upgrade: run the newer setup; it stops the service, replaces the files, `refresh`es and starts it. The pairing stays.
- Uninstall (Apps & features): removes the service; asks whether to delete the data folder (kept on a silent uninstall).

## Pairing after installing

Either open `http://127.0.0.1:8088/` on that PC and paste the code from LogiPulse (Online → Settings → Pair a
gateway), or run the **Start gateway** launcher downloaded from LogiPulse: it sees the installed service and opens
`/setup#pair=<code>` with the code filled in and the server it points at shown. Pairing still needs a click there,
so a link from another website cannot pair the gateway. A gateway that is already paired needs "Stop sending" first.

## Checking a built installer (needs an administrator, by hand)

1. Install on a test PC (or VM), pair with a test LogiPulse and the simulator, and check that values arrive.
2. `sc qc LogiPulseGateway` shows `SERVICE_START_NAME: NT AUTHORITY\LocalService`; `icacls "C:\ProgramData\LogiPulse Gateway"`
   lists only SYSTEM, Administrators and LOCAL SERVICE.
3. Restart the PC: the gateway reconnects without anyone logging in.
4. Upgrade with a newer build, then uninstall.

## Linux (ARM64 and x64), v0.20

For DIN-rail Linux boxes (Revolution Pi, SIMATIC IOT2050 and other ARM64 Debian devices) and x64 Linux PCs or VMs.

```sh
npm run gateway:linux                    # dist/gateway-linux/logipulse-gateway-<v>-linux-{arm64,x64}.tar.gz (+ .sha256)
npm run gateway:linux -- --arch arm64
```

The package holds the bundled gateway, the official Node.js build for the target (version and SHA-256 pinned in
`build-linux.ts`, cached in `.cache/`), `logipulse-gateway.service`, `install.sh`, `uninstall.sh`, `README.txt`
and `licences/`. The tarball is written by `build-linux.ts` itself, so file modes are right when built on Windows.

On the box (systemd required):

```sh
tar -xzf logipulse-gateway-<v>-linux-arm64.tar.gz
sudo sh logipulse-gateway-<v>-linux-arm64/install.sh [--port 8088] [--proxy http://proxy:8080] [--proxy-bypass .plant.local] [--no-start]
```

- `/opt/logipulse-gateway` (root-owned program), `/var/lib/logipulse-gateway` (pairing, PLC passwords, buffer,
  certificates; `0700`, the service user only), system user `logipulse-gateway` without login.
- systemd sandbox: no capabilities, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, private `/tmp` and
  devices, IP sockets only, syscall filter. `systemd-analyze security` rates it 1.4 ("OK").
- Stops with SIGINT (clean PLC session close), restarts after a failure, keeps retrying.
- `install.sh` again upgrades: it keeps the pairing and the port, and swaps the program folder only after the new one
  is complete. It refuses a package for another architecture.
- `sudo sh /opt/logipulse-gateway/uninstall.sh` removes the service and keeps the data; `--purge` deletes the data
  and the user too.
- The box has no screen: open the gateway's page through SSH, `ssh -L 8088:127.0.0.1:8088 <user>@<box>`, then
  `http://127.0.0.1:8088/` on your PC.

**Tested (x64, Debian 12, systemd 252 in a container):** install, service under the sandbox, pairing and PLC
password on the page, OPC UA SignAndEncrypt to the simulator with certificate approval, values flowing, restart from
the saved pairing, clean stop, upgrade, uninstall, purge, wrong-architecture refusal. **Not yet tested on ARM64
hardware**: the arm64 package differs only in the official Node.js build, but run the same steps on the first
Revolution Pi / IOT2050 before shipping.

## Proxy (v0.22)

If the plant network reaches the internet only through a proxy, the gateway sends its traffic to LogiPulse (pairing and
sync) through it. PLC traffic never goes through the proxy.

- Set it with the Windows installer's proxy page, `install.sh --proxy`, or `GATEWAY_PROXY`. Without any of these the
  gateway also reads `HTTPS_PROXY` / `NO_PROXY`. `none` switches it off. Order and details: `apps/gateway/src/proxy.ts`.
- HTTPS goes through an HTTP `CONNECT` tunnel: the proxy sees only host and port. TLS, and the mTLS client
  certificate, run end to end with LogiPulse. IT must allow `CONNECT` to the LogiPulse server on port 443.
- Proxy login: Basic, from `http://user:password@host:port` (URL-encode special characters, e.g. `@` as `%40`).
  The value is stored in `proxy.json` in the data folder (Windows: SYSTEM, Administrators and the service only;
  Linux: the service user only).
- A proxy that opens TLS for inspection needs its CA trusted (`NODE_EXTRA_CA_CERTS`) and cannot carry mTLS: ask IT
  to exempt the LogiPulse server.
- The gateway page shows "via proxy ..." next to the API, and a refused tunnel says why (login needed, host not
  allowed).

## Limits

- Proxy: no PAC/WPAD auto-detection and no NTLM/Kerberos (integrated Windows) proxy login. A proxy that needs one
  of these needs a rule from IT that lets the gateway through with Basic login or none.
- On a headless Linux box the page needs an SSH tunnel; a LAN page with a login is not built yet.
- The buffer writes to disk every second while values change: watch eMMC/SD wear on small boxes.
- The executables are not code-signed yet (WinSW's releases are unsigned too), so SmartScreen warns on download.
  Sign the setup and `LogiPulseGateway.exe` once LogiPulse has a code-signing certificate.
