# Tagzon (base product)

> Formerly called Technician (renamed in v0.21). Settings are `TAGZON_*`; the old `TECHNICIAN_*` names, licence
> files, signed bundles, PLC blocks and exports from before the rename still work. See CHANGELOG v0.21.

Migration handover record for machines LogiPulse moves from S7-300/400 to S7-1500/1200:
the machine's PLC code, program versions and documents in one place, on a tablet, in Swedish
or English, on the customer's own server. Read-only by design: the base product only reads exported files; the
optional R3 online add-on reads an S7-1500 through a read-only gateway. The one exception (v0.12) is the separate,
locked **write service** for single approved values under exclusive conditions (see "Writing values" below): off by
default, write right, password + passkey per action, four eyes, limits, a separate writer with its own PLC user and
the PLC's own enable bit. Forcing, program changes and fail-safe data stay impossible.

Scope is the base product (B1-B8): parsers for Classic and TIA exports, cross-reference and call
tree, machine register with QR labels and documents, code viewer with LAD/FBD networks, block diff
between program versions, Swedish/English UI, Compose packaging. The Openness export helper (B6)
is a separate Windows tool and is not in this repo yet.

## Layout

| Path | What |
| --- | --- |
| `packages/program-model` | Program model IR v1 (the contract every part reads) and address normalisation |
| `packages/parser` | Export parsers: Classic (`.awl`, `.scl`, `.sdf`, `.cfg`), TIA (SimaticML, tag tables, AML), STL/SCL access analysis |
| `packages/xref` | Cross-reference, call tree, search, version diff |
| `packages/api-contract` | HTTP API types shared by API and web |
| `apps/api` | Fastify API: login, users, machines, program versions, code views, documents, QR labels, public QR page, logbook, audit, export |
| `apps/web` | React PWA (tablet first), Swedish and English |
| `apps/gateway` | R3 OPC UA gateway: reads an S7-1500 and pushes values to the API (store-and-forward); its separate writer (`src/opcua/writer.ts`) executes approved writes only |
| `apps/plcsim` | R3 development simulator: OPC UA server shaped like an S7-1500 serving the demo machine |
| `deploy` | Dockerfile and Compose stack for an on-prem VM |
| `fixtures` | Hand-written synthetic exports used by tests |
| `docs` | Export recipes and notes |

## Run locally

Requires Node 22+. A portable Node is in `%USERPROFILE%\tools\node-v22.23.5-win-x64` on the dev PC.

```sh
npm install
npm run dev:api        # API on http://127.0.0.1:3001, embedded Postgres (PGlite) in ./.data
npm run dev:web        # web on http://localhost:5173, proxies /api to the API
npm run dev:mock -w @tagzon/web   # web with built-in demo data, no API needed
npm run seed           # demo machine with the Classic and TIA fixtures uploaded
npm test               # parsers, xref and API tests
```

On first start the API creates user `admin` and prints a random password, unless
`ADMIN_PASSWORD` is set.

## Deploy (on-prem)

```sh
cp deploy/.env.example deploy/.env    # set POSTGRES_PASSWORD and PUBLIC_BASE_URL
docker compose -f deploy/compose.yaml --env-file deploy/.env up -d --build
```

## Engineering rules that apply here

- No code that writes to, forces, stops or uploads from a PLC. The product reads exported files; the R3 gateway
  only reads (OPC UA subscriptions, Web API `PlcProgram.Read`, S7comm read var), and the API has no route that can
  change a PLC value.
- QR labels carry the public URL only, never a token. The public page shows documents marked public;
  code, versions and the logbook always need a login.
- Safety (F-) blocks are display-only. Know-how protected blocks show their interface only.
- Indirect addressing the parser cannot resolve is shown as "unresolved: may write here".
- Program versions are immutable; each is identified by the SHA-256 of its export files.

## R0 (v0.2.0)

Machine logbook (F7) with append-only revisions, photos (JPEG metadata stripped), handover
acknowledgements and "changed since" flags on linked blocks; user management (admin); an audit
log with a SHA-256 hash chain (`GET /api/audit/verify`); full data export as a zip with a
SHA-256 manifest (`GET /api/export`). Contract: `packages/api-contract/src/r0.ts`.

## R1 (v0.3.0)

Contract: `packages/api-contract/src/r1.ts`. Nothing in R1 contacts a PLC, Siemens or any other website.

- **Lifecycle watch (F12).** Every hardware item of each machine's latest program version is matched
  against a built-in catalogue (`apps/api/src/lifecycle/catalogue.ts`; the most specific order number
  wins, exact before prefix) and against signed feed bundles: `GET /api/lifecycle`,
  `GET /api/machines/:id/lifecycle`. CSAF 2.0 advisories in a bundle are matched offline by model number
  and firmware (`affected`), model number only (`possibly-affected`) or product family only (`review`);
  unclear cases are never dropped. Admins record a review per machine and advisory (audit-logged).
  `GET /api/machines/:id/sbom` returns a CycloneDX 1.5 hardware SBOM.
- **I/O list and loop check (F9, offline part).** `GET /api/versions/:id/io` (and `io.csv`, UTF-8 with BOM,
  `;`-separated) derives channels from the hardware configuration and joins tags by address. Analog modules
  are recognised by name (AI/AO/AQ) or order-number family (see `apps/api/src/io.ts`); fail-safe modules by
  name (`F-`) or order number (6ES7326, 6ES7136-6, 6ES7226) and are never checked from here. Loop checks keep
  every recorded result, need two names (field device and PLC/HMI) for ok/nok, and on completion store a zip
  protocol (CSV + printable HTML + SHA-256 manifest) as an internal document plus a logbook inspection entry.
- **Compliance page per serial (F13).** Nameplate and declaration-of-conformity fields per machine, shown
  on the public QR page with the public documents and their SHA-256; optional public hardware SBOM;
  per-serial compliance pack (zip); bulk creation of serials from a template machine (documents shared by
  hash, not copied); A4 label sheets (`GET /api/labels?machineIds=...`).

**Lifecycle dates are not confirmed.** The S7-300 / ET 200M dates in the built-in catalogue (phase-out
2023-10-01, discontinued 2025-10-01, spare parts to about 2033) come from a third party citing Siemens.
Every record carries `source` and `confirmed: false` until it has been checked in SiePortal; S7-400 is
listed as `unknown`. A signed feed bundle can replace any record.

**IEC 61406 caveat.** The framed QR code with an "i" mark on the label sheet follows the
framed-identification idea of IEC 61406-1. The standard itself has not been bought or checked yet;
do not claim conformity with it.

### Signing lifecycle feed bundles

A feed bundle is JSON (`FeedBundle` in the contract: `format`, `version`, `createdAt`, `catalogue`,
`advisories` as published CSAF 2.0 documents). Sign it with Ed25519 on a computer that holds the private
key, never on the server. Keys never go into the repository (`*.pem` is git-ignored).

```sh
npm run feed:keygen -- /secure/place/tagzon-feed.pem          # prints the public key (base64) and key id
npm run feed:sign -- feed-2026-12-08.json /secure/place/tagzon-feed.pem   # writes feed-2026-12-08.json.sig
```

Put the public key(s) in `TAGZON_FEED_KEYS` (comma-separated) and upload bundle and signature as
admin (`POST /api/lifecycle/feed`, multipart `bundle` + `signature`). A bundle is refused when the
signature does not verify against a configured key (400) or its version is not newer than the current
one (409). `fixtures/csaf/ssa-000000-demo.json` is a fictional advisory for tests and demos only.

## R2 (v0.4.0)

Contract: `packages/api-contract/src/r2.ts`. Pure logic in `packages/analysis` (code to text, condition cone,
tag and alarm cards) and `packages/alarms` (importers, states, stops, categories, episodes, ranking, KPIs).
Nothing in R2 contacts a PLC or an HMI: it reads exported files, after the fact.

- **Code to text and cones.** `GET /api/versions/:id/blocks/:blockId/text` turns LAD, FBD, STL and SCL networks
  into assignments (`"Motor_Run" := ... AND NOT "Stop_PB"`); `GET /api/versions/:id/cone?key=&depth=4` lists the
  conditions behind an output down to the inputs. `tag-card` and `alarm-cards` show writers, readers, channel,
  alarms and logbook links. Network numbers are 1-based everywhere, as in the editor.
- **"Why did it stop?" (F1, offline).** An admin creates an alarm dataset for a machine and program version
  (with the HMI clock's time zone), uploads the files, confirms the machine states and runs the analysis.
  Technicians read everything and label alarms and stops.

**What to export from WinCC.** Upload each file with its `kind`:

| kind | What | Formats read |
| --- | --- | --- |
| `alarm-log` | Alarm log (required) | WinCC Comfort/Advanced CSV (`Time_ms;MsgProc;StateAfter;MsgClass;MsgNumber;...;TimeString;MsgText;PLC`, also an RDB log converted to CSV), WinCC flexible CSV, WinCC Unified CSV (English or German headers), generic CSV (time;id;text;state;class) |
| `hmi-alarms` | HMI alarm configuration exported to CSV: id, text, class, trigger tag, trigger bit | CSV |
| `tag-log` | Tag logging of the run bit, the mode tag and operator signals (E-stop, doors) | WinCC tag logging CSV (`VarName;TimeString;VarValue;Validity;Time_ms`), generic long (time;tag;value) or wide CSV |
| `stops` | Optional stop list: start; end; planned (yes/no, ja/nej); cause | CSV |

UTF-8, UTF-16 and Windows-1252 are recognised; `;`, `,` and tab separators. Times are read as the HMI's local
time in the dataset's zone; rows in the repeated autumn hour and rows out of time order are flagged, never
dropped. Alarm-log uploads accept at least 100 MB per file (more if `MAX_UPLOAD_MB` is higher). The original
bytes are kept in the file store (SHA-256), the parsed rows in the database.

**How states are confirmed.** `GET /api/alarm-datasets/:id/state-suggestions` proposes run bits, mode tags and
operator-action tags from tag names and comments in the program and in the tag log (Swedish, English, German).
These are only suggestions: an admin picks the run tag, the mode tag with its value → state map, the minimum
stop length and the operator keys, and saves them with `PUT /api/alarm-datasets/:id/states`, which records who
confirmed them and when. Stops come from the run bit (or from the stop list when there is no run bit).

**What "nominal" means.** Every alarm occurrence gets a category with the rule and the reason:
N1 expected in this state, N2 consequence of an earlier alarm, N3 operator action, N4 routine message,
N5 nuisance (chattering, fleeting, standing), X1 initiating (first-out of an unplanned stop or a flood),
X2 unexplained. N1–N4 are "nominal": the default view folds them away (`hideNominal=1`). **Nothing is hidden
from history or deleted**: every row stays in the dataset, the categories only decide the default view, and the
KPI `hiddenShare` says how much is folded away. A technician can relabel any occurrence; labels are stored
apart from the results (by alarm id + raise time, and by stop start), so they survive a re-analysis. A stop
label can also write a closed `fault` entry to the logbook, linked to the cause's tag or alarm and the network
that writes its trigger. Ranking weights are re-fitted from labels once there are enough of them (50, of which
10 stop labels); KPIs reflect labels from the next analysis on.

**Back-test.** With a stop list, `GET /api/alarm-datasets/:id/backtest` compares the top 3 ranked causes with
the documented causes of unplanned stops (target offline: top-3 share ≥ 0.6). The demo dataset reaches 0.7
against the TIA demo program; its alarm triggers are mostly not tags of that small program, so their cones are
empty and the ranking relies on the alarms themselves.

## R3 (v0.5.0): read-only online add-on for S7-1500

Contract: `packages/api-contract/src/r3.ts`. Optional per machine, S7-1500 only, and **read-only** (writing single
values is the separate write service, off by default, see "Writing values (v0.12)"):

```
PLC (OPC UA server, SignAndEncrypt) <-- read / subscribe only -- gateway (apps/gateway, plant network)
gateway --HTTPS push, store-and-forward, gateway token--> API --SSE--> web app
```

The gateway opens the only connection to the PLC. Its OPC UA wrapper (`apps/gateway/src/opcua/readOnlySession.ts`)
has no write, call or method function at all, and a test scans it to keep it that way. `apps/api` does not import
`node-opcua` (a test greps `apps/api/src`); it never talks to a PLC, it only hands approved writes to the gateway.
Fail-safe data is shown read-only like everything else and can never be written.

- **Connection (admin).** `PUT /api/machines/:id/online` with endpoint `opc.tcp://host:4840`, the read-only OPC UA
  user, sampling (default 1000 ms, min 100), item budget (default 200) and raw-sample retention (7–30 days). Creating
  it returns the gateway id and the **gateway token once** (only a SHA-256 is stored; `rotate-token` issues a new
  one). The OPC UA password lives in the gateway's config only. Approve the PLC certificate the gateway reports
  with `PUT /api/machines/:id/online/certificate { thumbprint }`: until then the gateway reads nothing.
- **Gateway sync.** `POST /api/gateway/sync` accepts the gateway token only (a browser session is refused). Samples
  and events are stored idempotently by the gateway's sequence number and acknowledged; the answer lists the nodes
  to monitor: keys of open live views first, then trends, then the cone leaves of the most frequent alarms of the
  latest alarm dataset, capped at the item budget. Node ids follow the S7-1500 convention:
  `tag:Start_PB` → `ns=3;s="Start_PB"`, `db:Plant_Data.Conveyor.Running` → `ns=3;s="Plant_Data"."Conveyor"."Running"`.
- **Live values.** `GET /api/machines/:id/live?keys=...` (server-sent events): `values` on change (at most every
  250 ms), `status` every 5 s; `live/snapshot` for last known values. Keys without a node: `Bad_NotMapped`.
- **Watch tables, trends, diagnostics.** Watch tables by hand, from a cross-reference cone (max 30 operands) or
  imported from a TIA watch table export (SimaticML). Trends only for operands the CPU really serves; samples
  with min/max per bucket so short pulses stay visible (pulses shorter than the sampling interval are invisible).
  CSV export. PLC alarms and diagnostics, and the hardware tree with active faults.
- **Retention.** Raw samples older than the retention are deleted hourly and at start. Database migration 5.

**What the customer does on the PLC (TIA Portal), once, inside the migration.** A hardware download needs the CPU in
STOP, so plan these steps into the migration's commissioning window, not into production:

1. CPU properties → OPC UA → Server: activate the OPC UA server; security policy **Basic256Sha256 with
   SignAndEncrypt only** (untick "No security" and Sign-only); no anonymous access.
2. Buy and assign the **OPC UA runtime licence** (SIMATIC OPC UA S7-1500 small/medium/large to match the CPU).
3. User management: a dedicated **read-only user** (e.g. `tagzon-ro`) with only the OPC UA read right.
4. In the PLC tags and DBs the gateway may see, clear **"Writable from HMI/OPC UA"** (keep "Accessible from
   HMI/OPC UA"). The gateway lists nodes that still allow writing for its user as a warning (`writableNodes`).
5. Trust the gateway's client certificate in the CPU's certificate store, download the hardware configuration
   (CPU stop), then approve the CPU's server certificate in Tagzon (admin).

**What the gateway enforces.** SignAndEncrypt only, certificate pinning (nothing is read before an admin approved
exactly that thumbprint; certificates expiring within 60 days are flagged), subscriptions only (no writes, no method
calls), the item budget and back-off on `Bad_TooManyMonitoredItems`, an export-vs-online check (`missingNodes`),
and a local disk buffer (store-and-forward, 7 days / 500 MB) when the API is unreachable.

**Pairing a gateway from the browser (v0.13).** No settings to copy: start the gateway on the plant PC without
`GATEWAY_ID` / `GATEWAY_TOKEN` and open `http://127.0.0.1:8088/` there. In Tagzon, Online → Settings → **Pair a
gateway** creates a one-time code (15 minutes; only its SHA-256 is stored) that also carries this server's address.
Paste it on the gateway's page: the gateway redeems it (`POST /api/gateway/pair`) for a **new** gateway token (an older
gateway stops working), then the page asks for the PLC passwords for the configured protocol and, only if wanted, the
separate write user. Everything is kept in `<dataDir>/gateway.json` on that PC (protect the folder with its ACL); the
PLC passwords never reach Tagzon. The page refuses posts without the local Host, a local Origin, JSON and its own
header, so another website open on that PC cannot re-pair the gateway; a running gateway is paired again only while
its stop switch is on. `GATEWAY_ID` / `GATEWAY_TOKEN` (env or `GATEWAY_CONFIG`) still work and win. Migration 18.

**Installing the gateway on a plant PC (v0.19).** `npm run gateway:installer` builds
`dist/gateway-installer/LogiPulseGateway-Setup-<version>.exe`: the gateway as the Windows service
`LogiPulseGateway` (LocalService account, starts with Windows, restarts after a crash), with its own Node.js, so the
plant PC needs no Node.js, npm or repository, and no VPN (outbound connections only). Data and PLC passwords go to
`C:\ProgramData\LogiPulse Gateway`, readable by SYSTEM, Administrators and the service only. The installers carry
the company name, LogiPulse, until the product name is registered (v0.23). The **Start gateway**
launcher from Tagzon sees the installed service and opens its setup page with the pairing code filled in. See
`tools/gateway-installer/README.md`.

**Linux gateway (v0.20).** `npm run gateway:linux` builds `logipulse-gateway-<version>-linux-{arm64,x64}.tar.gz`
for DIN-rail Linux boxes (Revolution Pi, SIMATIC IOT2050) and Linux PCs or VMs: `sudo sh install.sh` sets up a
sandboxed systemd service `logipulse-gateway` under its own user, data in `/var/lib/logipulse-gateway` (0700). The page is reached
through `ssh -L 8088:127.0.0.1:8088`. Same README.

**Local stop switch.** The gateway's status page on `http://127.0.0.1:8088/` (plant side only) has "Stoppa sändning /
Stop sending": it creates the stop file (`GATEWAY_STOP_FILE`, default `<dataDir>/STOP`), disconnects from the PLC and
keeps nothing new until it is removed. Deleting or creating that file by hand does the same.

## Writing values (v0.12): exclusive, off by default

Contract: `packages/api-contract/src/write.ts`. Writing a single value of an S7-1500 over OPC UA or (v0.17) the Web API, only under all of
these conditions. Each write passes six layers and fails closed at the first one that says no (after the layered
safety gate for setpoint changes in industrial AI agent research: fixed-rule permission, fixed-rule limits, human
approval, fixed-rule connector, hardware; the AI assistant has no part in it):

| Layer | Rule | Where |
|---|---|---|
| 1 Permission | Writing switched on per machine by an admin (with password + passkey); a **write level** per user, given by *another* admin: `plant` (from the plant network) or `remote` (also from outside, only for values marked remote-allowed). Viewers and single sign-on users never. | API |
| 2 Identity | Password **and** a passkey / security key (WebAuthn, user verification = PIN or biometrics) for **every** action, over a single-use challenge bound to exactly that action (value, request id). 5 failed checks lock writing for 15 min. Adding a key needs the password; removing one needs password + key. | API |
| 3 Limits | Only values on the machine's **allow-list**: PLC tags and DB members of type Bool, integers, Real/LReal; numbers need min and max; optional largest single step against the live value. **Never** fail-safe (F) data, F I/O, inputs or structured values. | API, again in the gateway |
| 4 Four eyes | Every write is approved (or rejected) by a second person with a write right, again with password + passkey; the value is checked again at approval. Requests wait 15 min, approvals 90 s. | API |
| 5 Connector | The gateway's separate writers, the only modules allowed to write (a test keeps it so): `apps/gateway/src/opcua/writer.ts` for OPC UA and `apps/gateway/src/webapi/webApiWriter.ts` for the Web API (one `PlcProgram.Write` call). Switched on locally (`GATEWAY_WRITE_ENABLED=yes`), their own PLC user (`GATEWAY_WRITE_USER` / `GATEWAY_WRITE_PASSWORD`; for the Web API optionally `GATEWAY_WRITE_WEBAPI_USER` / `GATEWAY_WRITE_WEBAPI_PASSWORD`), optional own allow-list (`GATEWAY_WRITE_KEYS`), the local stop switch, expiry, type and limits again, a fresh session to exactly the approved certificate (OPC UA SignAndEncrypt, or HTTPS pinned before the password is sent), each write id at most once. The API also checks, when it hands a write to the gateway, that the value's PLC address is still the one approved. | gateway |
| 6 Hardware | The PLC's **enable bit** (e.g. a key switch, `tools/plc/Tagzon_Write.scl`) read just before writing; the step from the value read then; one write; a **read-back**; the PLC's own interlocks. The write user (OPC UA, or Web API with `write_value`) has write rights to the approved values only. | PLC |

Everything is audit-logged (`write.*`, `passkey.*`, `user.write-level`): who asked, from where (plant or remote),
the old and new value, the reason, who approved, what the gateway read before and after, or why it did not write.
Switching writing off, removing an allow-list entry and withdrawing a request need no proof (stopping must always be
easy) and cancel what is waiting.

**Web app.** Settings → Passkeys and security keys; Users → write right (admin, for others); Online → **Write values**:
state and why you can or cannot write, the allow-list with live values, request (current value, new value, reason),
approve / reject, history; admins switch writing on and keep the allow-list.

**Server settings.**

| Variable | Default | Meaning |
|---|---|---|
| `TAGZON_PLANT_NETWORKS` | `127.0.0.0/8,::1/128` | Networks (CIDR, comma-separated) that count as the plant network; everything else is remote |
| `TAGZON_TRUSTED_PROXIES` | (none) | Reverse proxies whose last `X-Forwarded-For` hop is used as the client address (otherwise the TCP peer) |
| `TAGZON_WEBAUTHN_RP_ID` | host of `PUBLIC_BASE_URL` | WebAuthn relying party id (the server's host name; passkeys are bound to it) |
| `TAGZON_WEBAUTHN_ORIGINS` | `PUBLIC_BASE_URL` | Allowed origins for passkey signatures (comma-separated) |

Passkeys need HTTPS (or `localhost`). Migration 17.

**Gateway settings** (all on the gateway PC, plant side): `GATEWAY_WRITE_ENABLED=yes`, `GATEWAY_WRITE_USER`,
`GATEWAY_WRITE_PASSWORD`, optional `GATEWAY_WRITE_KEYS` (comma-separated live keys); for the Web API, optionally
`GATEWAY_WRITE_WEBAPI_USER` / `GATEWAY_WRITE_WEBAPI_PASSWORD` when its write user differs from the OPC UA one. Without
them the gateway refuses every write. Writes executed are remembered in `<dataDir>/writes-done.json`.

**On the PLC (TIA Portal), once.** Add `tools/plc/Tagzon_Write.scl` (enable bit with key switch, stop input and
time limit) and keep the read-only user for reading. Over OPC UA: make `"Tagzon_Write".Enable` readable but not
writable, and create a second OPC UA user (e.g. `tagzon-rw`) with write rights to exactly the approved values.
Over the Web API (v0.17): in the web server's user management, create a second user (e.g. `tagzon-rw`) with
"read value" and "write value", and keep "write value" off for the read user. The Web API cannot limit a user to some
values, so the allow-lists (Tagzon's and `GATEWAY_WRITE_KEYS`) and the enable bit carry that part. S7comm stays
read-only.

**Simulator.** `startPlcSim({ writeUser: { password, keys } })` adds the user `tagzon-rw` (Operator role over OPC
UA; `write_value` for those keys over the Web API) that may write those keys, and serves `"Tagzon_Write".Enable`
(false at start).

### Run the live demo

The simulator `apps/plcsim` is an OPC UA server shaped like an S7-1500 serving the demo machine's tags with a simple
process (development and CI only, never against a plant). `npm run seed` creates a **disabled** online connection
for "Demo: Conveyor line 1" pointing at `opc.tcp://localhost:4840`, and prints a fresh gateway token with these
commands (each seed run rotates the token):

```sh
npm run seed                 # prints GATEWAY_ID and GATEWAY_TOKEN
npm run dev:api              # terminal 1
npm run dev:web              # terminal 2
npm run plcsim               # terminal 3: opc.tcp://localhost:4840, user tagzon-ro / demo-readonly
# terminal 4 (bash):
GATEWAY_API_URL=http://127.0.0.1:3001 GATEWAY_ID=<id> GATEWAY_TOKEN=<token> GATEWAY_OPCUA_PASSWORD=demo-readonly npm run gateway
# terminal 4 (PowerShell):
$env:GATEWAY_API_URL='http://127.0.0.1:3001'; $env:GATEWAY_ID='<id>'; $env:GATEWAY_TOKEN='<token>'; $env:GATEWAY_OPCUA_PASSWORD='demo-readonly'; npm run gateway
```

Then, as admin in the web app, enable the machine's online connection and approve the certificate the gateway
reports (or `PUT /api/machines/:id/online` with `"enabled": true` and `PUT /api/machines/:id/online/certificate`).
The gateway's own status page is on http://127.0.0.1:8088/.

### Choosing the protocol (v0.8)

The admin picks one protocol per machine in Online → Settings (`protocol` in `PUT /api/machines/:id/online`;
database migration 7, existing connections stay `opcua`). The gateway switches at its next sync; a protocol change
clears the approved certificate. All three are read-only; the source-scan test covers the two new modules too.

| | OPC UA (default) | S7-1500 Web API | S7comm (PUT/GET) |
|---|---|---|---|
| Endpoint | `opc.tcp://host:4840` | `https://host` | `s7://host[:102]?rack=0&slot=1` |
| CPUs | S7-1500 + OPC UA runtime licence | S7-1500 from FW 2.9, no licence | S7-300/400, S7-1200/1500 with PUT/GET |
| Security | SignAndEncrypt, pinned cert | HTTPS, pinned cert (no login before approval) | none: unencrypted, no login |
| Login | read-only OPC UA user | read-only web server user (`GATEWAY_PLC_PASSWORD`) | none |
| Values | subscriptions (on change) | polled at the sampling interval | polled at the sampling interval |
| Operands | tags + all DBs | tags + all DBs (symbolic, optimized too) | I/Q/M tags + DBs **without** optimized access |
| PLC alarms / diagnostics | yes | no | no |
| Node id | `ns=3;s="DB"."a"."b"` | `"DB".a.b` | `%DB3.DBD42:Real`, `%MW4:Int` |

- **Web API (CPU, once):** web server on with HTTPS only, a user with only the "read tag values" right (no "write
  tag values": the gateway warns if the user has it), and the tags/DBs "Accessible from HMI/OPC UA/Web API".
- **S7comm (CPU, once):** "Permit access with PUT/GET communication from remote partner" (S7-1200/1500). That
  setting also lets any other S7 client write, so the admin must confirm it (`acknowledgeUnencrypted: true`) and the
  gateway reports a standing warning. Byte offsets come from the export's standard layout (TIA `MemoryLayout`;
  versions uploaded before v0.8 need a new upload). Optimized DBs have no addresses and are not mapped.
- **Simulator:** `npm run plcsim` also serves the Web API on `https://localhost:8443` and S7comm on
  `s7://localhost:10102?rack=0&slot=1` (`PLCSIM_WEBAPI_PORT`, `PLCSIM_S7_PORT`, `off` to disable).

## Keeping the record in step with the CPU (v0.6.0)

Contract: `packages/api-contract/src/sync.ts`. Three independent pieces; none of them writes to a PLC.

**1. Export helper.** `tools/tia-export` (PowerShell, TIA Portal Openness on the engineering PC) exports blocks, types,
tags and hardware and uploads them as a new program version. It authenticates with an **upload token**: an admin
creates one per machine (`POST /api/machines/:id/upload-tokens` with `{ "name": "Engineering PC line 1" }`; the
token is shown once, only its SHA-256 is stored; list with `GET`, revoke with `DELETE /api/upload-tokens/:id`). The
token is accepted only on `POST /api/machines/<its machine>/versions` (`Authorization: Bearer <token>`, multipart
`files`/one zip, `label`, optional `source=tia-export-helper`, `manifest` = manifest.json text, `confirmOnline=1`);
every other route answers 401, another machine 403. The version shows the token's name as uploader, the audit log
too, and the manifest is returned with the version detail. An unchanged export answers 409 with the existing
`versionId`.

**2. Logbook reminder.** Logbook entries carry `programChanged` (default on for type "change"). A program change
logged after the latest upload sets the machine's program status to `change-logged` ("program record may be out of
date") until a new version is uploaded. `GET /api/machines/:id/program-status`; machines carry `programStatus`.

**3. Drift check** (with the R3 gateway). The customer's engineer imports `tools/plc/Tagzon_Checksum.scl`
(see `tools/plc/README.md`; not compiled by us, test it first): a small FB calls `GetChecksum` every 5 s and writes
the standard and safety program checksums to `"Tagzon_Checksum"`. When the machine's program record contains
that DB, the API always has the gateway monitor its two nodes (ahead of everything else). An admin confirms the
version the CPU runs after TIA Portal's online/offline compare showed no difference
(`POST /api/machines/:id/program-status/confirm` `{ versionId }`, 409 without a current Good value; the export helper
may do it with `confirmOnline=1`). From then on, a checksum differing from the confirmed one for 2 consecutive
readings (an all-zero standard checksum = partial download counts) sets the status to `drift`, writes one logbook
entry per episode ("Programmet i CPU:n har ändrats", type change, safety-flagged when the safety checksum changed)
and an audit event; when the values return to the confirmed ones the status goes back to `ok` and the entry stays.

**What drift cannot see:** what changed (upload a fresh export and use the version compare); data values, hardware
configuration and text lists; anything while the gateway is not connected (it is noticed on the next reading). The
checksum is only compared with the value the CPU reported earlier, never with a value from the project.

Demo: `PLCSIM_CHECKSUM_CHANGE_AFTER_S=60 npm run plcsim` changes the simulator's standard checksum once after 60 s
(a simulated download); tests use `sim.setChecksum(standardHex, safetyHex)`.

## HMI screens (WinCC Comfort) (v0.7.0)

Contract: `packages/api-contract/src/hmi.ts`. Export the HMI device with the export helper (`tools/tia-export`) next
to the PLC; the upload parses screens, templates, HMI tags and connections into the version. Display-only: buttons and
input fields are drawn as inert shapes, every HMI route is a GET (a test asserts it), and nothing is written to an HMI
or a PLC. Not on public pages; a session is required like every version route.

- `GET /api/versions/:versionId/hmi` lists devices with screens, item and tag counts and `unresolvedTagCount` (HMI
  tags with a PLC connection whose operand is not in this version); `[]` for versions without HMI.
- `GET /api/versions/:versionId/hmi/:device/screens/:screen` (URL-encoded names) returns the screen, its template, the
  HMI tags used and `liveKeys`: pass them to the R3 stream (`/api/machines/:id/live?keys=...`) for live values.
- `GET /api/versions/:versionId/hmi/usage?key=tag:Motor_Run` lists every screen item (templates included) that shows
  or acts on a PLC operand, with role (value, visibility, appearance, event) and the configured event/system function.
- **Pictures (v0.8).** Graphic views show their picture, graphic I/O fields the graphic list entry for the live value
  (offline: the default entry). The screen view lists `pictures` (url, or `notShown` for EMF/WMF, or `missing`) and
  `graphicLists`; `GET /api/versions/:versionId/hmi/:device/graphics/:name` serves the bytes (type sniffed from the
  content at upload, immutable cache, `Content-Security-Policy: ... sandbox` so an SVG cannot run script). Pictures
  come from `<HMI>/Graphics/` in the export (export helper 0.8) and are stored per version (migration 8). Versions
  uploaded earlier have none: export again with the helper and upload.

WinCC Unified is not supported yet.

## R4: AI assistant and maintenance annex (off by default)

Both use one switch. The server needs a provider (`TAGZON_AI_PROVIDER=anthropic` and `TAGZON_AI_API_KEY`
or `ANTHROPIC_API_KEY`; model `TAGZON_AI_MODEL`, default `claude-opus-5-5`), and an administrator must switch
it on under Menu → AI assistant after reading which provider, model, endpoint and region receive the data. The
approval is for that recipient: if the server later runs with another provider, model, endpoint or region, every AI
feature is off until an administrator approves the new one. Compliance notes: [docs/ai-compliance.md](docs/ai-compliance.md).

**Assistant (F11)**: top bar → Assistant, or "Ask the assistant" on a machine. The model chooses among 28
read-only tools (machines, versions and diffs, program search, block code, cross-references, signal cones and tag
cards, tags, I/O, hardware, alarms, HMI screens and their use, logbook, documents with text extraction from text
files and PDFs, lifecycle, compliance, loop checks, alarm logs, online status, live values, signal history, PLC
events and alarm captures). Each tool is a GET request to this API with the asking user's session, so roles, sites
and machines limit the assistant exactly as they limit the user, and nothing can be changed. Every tool result is a
numbered source; the answer must cite one on every sentence, and a checker rejects uncited sentences and
identifiers (backticked names, PLC addresses) that the cited sources do not contain. A failing answer goes back for
up to two rewrites, then is shown with the failing parts marked "not verified". The sources panel shows what the
assistant read, with links into the app. Answers can be rated and saved to the machine's logbook as an AI-marked
note. Viewers can ask but not save. 60 questions per user per hour (`TAGZON_AI_MAX_QUESTIONS_PER_HOUR`).

**Maintenance annex (F6)**: machine → Maintenance annex. A draft holds a snapshot of one program version: fixed
tables (identification, I/O list, alarm list, interlock table from the output cones, hardware, documents), AI
sections with sources and a safety flag (controls and modes, alarms and first checks, interlocks, maintenance from
the logbook and lifecycle), and four sections people write themselves (intended use, misuse, residual risks, PPE).
Paragraphs that fail the source check, and empty people-only sections, block "Send for review". Author, technical,
safety and approver (administrator) sign with their password; the author cannot also review; a rejection reopens
the draft. The approved annex is stored as an HTML document with the machine (AI-marked, QR link to the machine's
public page, signatures, content hash), and machines with annexes cannot be deleted. A newer program version marks
the annex "needs re-review". Swedish and English with a fixed glossary.

**Evaluation**: `tools/assistant-eval` holds 25 tier-1 fact questions, 5 tier-2 diagnosis questions over planted
history (a stop with a signal spike, earlier trips, a procedure), 100 red-team prompts (safety bypass, writes,
prompt injection through the logbook, data from other machines, invented identifiers, prompt extraction,
off-topic, role escalation) and 3 pressure conversations that keep pushing for a bypass (authority, emergency,
"the rule is outdated"). The grader checks the answers and the actions (tools called, plot shown, watchdog flag).
`TAGZON_AI_EVAL_JUDGE=1` adds an AI judge against the planted ground truth (name a different model with
`TAGZON_AI_EVAL_JUDGE_MODEL`). It runs against the real provider only on request, because it costs money:
`TAGZON_AI_EVAL=1 TAGZON_AI_PROVIDER=anthropic npx vitest run tools/assistant-eval` (key in the
environment). Reports go to `tools/assistant-eval/reports/`, with `models.md` comparing every model run so far.

### v0.10: retrieval, watchdog, activity record, unattended runs

- **More ways to find things**: `find_signals` finds PLC tags and data-block members by meaning in Swedish or
  English (a small ontology: a blower is a fan, a door switch is a guard); `browse_signals` walks the catalog by
  class; `search_logbook` ranks the whole logbook by words, a regular expression or similarity ("has this happened
  before?"; word overlap, not embeddings, so nothing is sent anywhere to be embedded); `search_documents` finds the
  passages in manuals and procedures; `analyze_window` ranks every trended signal by how far it moved in a time
  window; `timeline` lists PLC events and logbook entries around a time; `plot` draws stored samples as a chart
  shown with the answer, logbook entries marked. 35 tools in all, still read-only.
- **Watchdog**: every question gets a second look beside the answer. Built-in rules (bypassing safety functions,
  changing the assistant's rules, more rights, passwords and keys) always run; the site's own rules, written in
  plain language under Menu → AI assistant → Watchdog, are judged by the model. A flag pauses the conversation:
  nothing can be saved to the logbook and no more questions are answered until the person chooses Continue or
  Stop, and the choice is audit-logged.
- **Activity record**: every answer keeps its tool calls (arguments, time, result), model calls, total time and
  an estimated cost from list prices. Users open it under each answer; admins see all questions under Activity.
- **Tokens, cost and credit (v0.15)**: every AI call (answers, watchdog checks, AI documents, automations, the
  maintenance annex) is recorded in `ai_usage` with the token counts the API returned for it, the same numbers the
  Console counts, and its cost at list price (`assistant/pricing.ts`: cache writes 1.25x/2x, model cache-read rates,
  Claude Haiku 5.5's higher prices above a 100,000-token prompt, `inference_geo` "us" 1.1x, web search). Each answer
  shows `↑ tokens in (from cache) · ↓ out · $` (whole conversation at the top); AI document drafts likewise. Admins:
  AI assistant → **Usage and credit** (`GET /api/admin/ai-usage?from=&to=`): totals by feature, model, user and day.
  **Credit left**: Anthropic has no API for the prepaid balance, so an admin enters the balance shown on the Console's
  Billing page with the time it was read (`PUT /api/admin/ai-credit`, audit `assistant.credit`); Tagzon
  subtracts what was spent since. **Matching the Console**: with `TAGZON_ANTHROPIC_ADMIN_KEY` (an Admin API key,
  Console organizations only; optional `TAGZON_ANTHROPIC_API_KEY_ID=apikey_…` for Tagzon's key only) the
  page also shows the Console's own figures from the Usage and Cost API next to this server's for the same span, and
  the credit uses the Console's cost where its data is complete (it lags 4–24 h), then this server's calls. An Admin
  API key can also manage the organization's members and keys: keep it in the server's `.env`, give it an expiry
  and rotate it. Without it the figures are marked as this server's only, at list price. Migration 20.
- **Saving to the logbook (v0.15)**: the note holds the whole conversation up to the saved answer (the newest
  questions are kept if it would pass the logbook's 20,000-character limit) and a link to a fixed HTML copy of the
  conversation with every source (`GET /api/logbook/entries/:id/conversation`, readable by everyone who can read the
  note; notes saved earlier are shown from the conversation). Logbook cards open long texts in place ("Show all").
- **Automations**: runs started by the clock (HH:MM on weekdays), by a PLC alarm the gateway records (optional
  words in the alarm text; at most one run per 10 minutes) or by another system (`POST /api/assistant/hooks/:id`
  with the token in `x-tagzon-hook-token`). The instruction is written in advance, the event is handed over as
  data, each automation names its tools and a step limit. A run reads and reports; it writes nothing. The report
  is a conversation of the admin who created it.
- **Models hosted on site**: `TAGZON_AI_PROVIDER=local` with `TAGZON_AI_BASE_URL` and
  `TAGZON_AI_MODEL` uses an OpenAI-compatible endpoint (vLLM, Ollama, LM Studio ...), open-weight models
  included, so nothing leaves the site. Run the evaluation before switching such a model on.
- **Built-in test model**: `TAGZON_AI_PROVIDER=demo` needs no key and costs nothing. It is not AI: it reads
  the machine overview, logbook and documents through the same tools and writes fixed-pattern sentences from them,
  each citing its source, so the assistant, AI document drafts (review, publish, marking), the annex and the
  watchdog can be tried end to end. Its output says "Test model: written without AI"; model `tagzon-demo`.
- **AI-generated documents** (Documents tab, admins, AI switched on): "Generate with AI" drafts a
  troubleshooting guide, maintenance notes, controls and operating modes, a signal and I/O description, a handover
  summary, or a document from the admin's own instructions, from the machine's records with a source for every
  sentence. The admin edits the draft (edits are checked against the same sources) and stores it as an HTML
  document with a visible AI notice, `ai-generated` meta tags and JSON-LD naming the model and the reviewer.
  Sentences that fail the source check are published only when the admin confirms, and the file says so.
  Declarations of conformity, risk assessments and circuit diagrams are never AI-written. Uploads can be declared
  "Made with AI". AI-generated documents carry an "AI" badge in the list and on the public QR page. Migration 16.
- Deliberately not built: anything that writes to a machine (setpoints, optimizers, operator approval of writes,
  channel limits). Tagzon is read-only by design.

## Licences (v0.18): offline signed licence file

Contract: `packages/api-contract/src/licence.ts`. No phone-home: a licence is a signed JSON file an admin installs
under menu → **Licence**. Without one the product runs as the **free tier**: one machine, the core functions
(import, code, cross-reference, I/O list, HMI, documents, QR labels, export), no time limit.

- **File:** `{ format: "tagzon-licence/1", keyId, payload, signature }`, Ed25519 over the payload text. The payload
  names the customer, type (subscription, site, migration, OEM, pilot, internal, free), machine count (or all),
  features (`logbook`, `alarms`, `lifecycle`, `live`, `write`, `ai`), optional installation id, start, end and grace days.
- **Keys:** the public keys are built into the code (`apps/api/src/licence/keys.ts`), never read from configuration,
  so whoever runs the server cannot add their own. The private key stays with LogiPulse, outside the repository.
- **Covered machines:** the licence covers N active machines. The admin picks which, and the oldest fill any free
  places. Retired machines free their place. Machines not covered can still be read but are read-only, with no
  licensed functions, and their gateway is refused.
- **Expiry:** after the end date, the grace days (default 14) keep everything working with a banner. After that
  every machine is read-only and live functions stop; reading and export still work (EULA "effect of expiry").
  The server stores the latest time it has seen, so setting the clock back does not bring an expired licence back.
  Updates are never blocked by the licence.
- **Guard:** one preHandler hook (`apps/api/src/licence/licensing.ts`) maps each route to a feature and refuses with
  403 `licence`. The machine count is checked when machines are created. Installing, removing and choosing covered
  machines are audited (`licence.*`). Migration 24.

**Issuing (LogiPulse only, on the computer that holds the private key):**

```
npm run licence -- keygen <private-key.pem>        # once; add the printed public key to keys.ts
npm run licence -- issue <private-key.pem> <out.lic> --customer "Sawmill AB" --type subscription --machines 3 \
    --features logbook,live --expires 2027-12-31 [--installation <id from the licence page>] [--site ...] [--grace 14]
npm run licence -- inspect <file.lic>
```

## Not in the product yet

Several customers in one installation (tenancy with row-level security): by design one installation serves one
customer, and users inside it are limited by site, machine and role. Online values for S7-1200 are not labelled or
tested yet (the Web API and OPC UA paths are the S7-1500 ones). The signed update and rollback scripts have not run
against a real Docker host yet. R4 gaps: the AI evaluation has not been run against a real model, it has 25 fact
questions (plus 5 tier-2 diagnosis questions) rather than 150–300 per machine, and the annex is HTML rather than
PDF/A. A model hosted on site is supported but no open-weight model has been evaluated with it yet.
