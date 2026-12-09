# Technician (base product)

Migration handover record for machines LogiPulse moves from S7-300/400 to S7-1500/1200:
the machine's PLC code, program versions and documents in one place, on a tablet, in Swedish
or English, on the customer's own server. Read-only by design: the base product only reads exported files; the
optional R3 online add-on reads an S7-1500 through a read-only gateway and never writes to a PLC.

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
| `apps/gateway` | R3 read-only OPC UA gateway: reads an S7-1500 and pushes values to the API (store-and-forward) |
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
npm run dev:mock -w @technician/web   # web with built-in demo data, no API needed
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
  only reads and subscribes over OPC UA, and the API has no route that can change a PLC value.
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
npm run feed:keygen -- /secure/place/technician-feed.pem          # prints the public key (base64) and key id
npm run feed:sign -- feed-2026-12-08.json /secure/place/technician-feed.pem   # writes feed-2026-12-08.json.sig
```

Put the public key(s) in `TECHNICIAN_FEED_KEYS` (comma-separated) and upload bundle and signature as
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

Contract: `packages/api-contract/src/r3.ts`. Optional per machine, S7-1500 only, and **strictly read-only**:

```
PLC (OPC UA server, SignAndEncrypt) <-- read / subscribe only -- gateway (apps/gateway, plant network)
gateway --HTTPS push, store-and-forward, gateway token--> API --SSE--> web app
```

The gateway opens the only connection to the PLC. Its OPC UA wrapper (`apps/gateway/src/opcua/readOnlySession.ts`)
has no write, call or method function at all, and a test scans it to keep it that way. `apps/api` does not import
`node-opcua` (a test greps `apps/api/src`) and no route can change a PLC value. Fail-safe data is shown read-only
like everything else.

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
3. User management: a dedicated **read-only user** (e.g. `technician-ro`) with only the OPC UA read right.
4. In the PLC tags and DBs the gateway may see, clear **"Writable from HMI/OPC UA"** (keep "Accessible from
   HMI/OPC UA"). The gateway lists nodes that still allow writing for its user as a warning (`writableNodes`).
5. Trust the gateway's client certificate in the CPU's certificate store, download the hardware configuration
   (CPU stop), then approve the CPU's server certificate in Technician (admin).

**What the gateway enforces.** SignAndEncrypt only, certificate pinning (nothing is read before an admin approved
exactly that thumbprint; certificates expiring within 60 days are flagged), subscriptions only (no writes, no method
calls), the item budget and back-off on `Bad_TooManyMonitoredItems`, an export-vs-online check (`missingNodes`),
and a local disk buffer (store-and-forward, 7 days / 500 MB) when the API is unreachable.

**Local stop switch.** The gateway's status page on `http://127.0.0.1:8088/` (plant side only) has "Stoppa sändning /
Stop sending": it creates the stop file (`GATEWAY_STOP_FILE`, default `<dataDir>/STOP`), disconnects from the PLC and
keeps nothing new until it is removed. Deleting or creating that file by hand does the same.

### Run the live demo

The simulator `apps/plcsim` is an OPC UA server shaped like an S7-1500 serving the demo machine's tags with a simple
process (development and CI only, never against a plant). `npm run seed` creates a **disabled** online connection
for "Demo: Conveyor line 1" pointing at `opc.tcp://localhost:4840`, and prints a fresh gateway token with these
commands (each seed run rotates the token):

```sh
npm run seed                 # prints GATEWAY_ID and GATEWAY_TOKEN
npm run dev:api              # terminal 1
npm run dev:web              # terminal 2
npm run plcsim               # terminal 3: opc.tcp://localhost:4840, user technician-ro / demo-readonly
# terminal 4 (bash):
GATEWAY_API_URL=http://127.0.0.1:3001 GATEWAY_ID=<id> GATEWAY_TOKEN=<token> GATEWAY_OPCUA_PASSWORD=demo-readonly npm run gateway
# terminal 4 (PowerShell):
$env:GATEWAY_API_URL='http://127.0.0.1:3001'; $env:GATEWAY_ID='<id>'; $env:GATEWAY_TOKEN='<token>'; $env:GATEWAY_OPCUA_PASSWORD='demo-readonly'; npm run gateway
```

Then, as admin in the web app, enable the machine's online connection and approve the certificate the gateway
reports (or `PUT /api/machines/:id/online` with `"enabled": true` and `PUT /api/machines/:id/online/certificate`).
The gateway's own status page is on http://127.0.0.1:8088/.

## Not in the product yet

Keycloak, tenancy and row-level security (still local users and sessions); online loop check (F9 online part);
live alarm analysis (R2 covers exported logs only); online values for S7-300/400 and S7-1200 (R3 is S7-1500 only); AI (R4).
Parsing runs in the request thread; move it to a worker before very large exports.
