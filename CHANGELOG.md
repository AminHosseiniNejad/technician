# Changelog

Each release is a git tag. Run any of them with `scripts/run-version.ps1 <tag>`.

## Unreleased

- v0.23 **Installers named LogiPulse Gateway** (the product name stays out of customer material until it is
  registered). Windows: `LogiPulseGateway-Setup-<v>.exe`, service `LogiPulseGateway`, `C:\Program Files\LogiPulse
  Gateway`, data in `C:\ProgramData\LogiPulse Gateway`. Linux: `logipulse-gateway-<v>-linux-<arch>.tar.gz`, service
  and user `logipulse-gateway`, `/opt/logipulse-gateway`, data in `/var/lib/logipulse-gateway`. The Start gateway
  launcher looks for the `LogiPulseGateway` service. Nothing was installed under the Tagzon names, so there is no
  migration. The gateway's own status and setup pages, its messages and log lines, and its OPC UA application name
  (shown in the PLC's certificate list) say LogiPulse too; the web app keeps the name Tagzon.

- v0.22 **Gateway through an HTTP proxy.** Pairing and sync to Tagzon go through a proxy when one is set:
  `GATEWAY_PROXY` / `GATEWAY_NO_PROXY`, `proxy.json` in the data folder (written by the Windows installer's new
  proxy page, `/PROXY=` `/NOPROXY=` silently, and `install.sh --proxy URL --proxy-bypass LIST`), else
  `HTTPS_PROXY` / `NO_PROXY`; `none` switches it off. HTTPS runs through an HTTP CONNECT tunnel, so TLS and the mTLS
  client certificate stay end to end; Basic proxy login from the URL; a plain-http development API is forwarded.
  No new dependency. PLC traffic never uses the proxy: the read-only tests check that only the uplink uses the
  tunnel and the tunnel refuses port 102. The gateway page shows "via proxy", the log shows it without the password,
  and refusals say what IT should change (login needed, host not allowed). Not supported: PAC/WPAD, NTLM/Kerberos.
- v0.21 **Renamed to Tagzon.** Every name people see (web app, PWA, gateway pages, Windows installer and service
  `TagzonGateway`, Linux package and service `tagzon-gateway`, export helper `Export-ToTagzon.ps1`, PLC sources
  `Tagzon_Checksum.scl` / `Tagzon_Write.scl`, docs), the settings (`TAGZON_*`) and the packages (`@tagzon/*`).
  What exists under the old name keeps working: `TECHNICIAN_*` settings (read as `TAGZON_*` unless that is set, in
  the API and in `deploy/compose.yaml`), licence files `technician-licence/1`, feed bundles `technician-feed/1`,
  update bundles `technician-update/1`, the PLC block `Technician_Checksum`, HMI device files
  `TechnicianHmiDevice`, the webhook header `x-technician-hook-token`, `TECHNICIAN_UPLOAD_TOKEN` in the export
  helper and `TECHNICIAN_DIR` in the gateway launcher. Browser settings move from `technician.*` to `tagzon.*` once.
  Kept on purpose: the user role "technician" (database), the Compose project, database, user and volume names
  (existing data), the image's user, the offline logbook store `technician-offline` (unsent entries) and the OPC UA
  application URIs `urn:technician:*` (no re-trusting of certificates in PLCs).

- v0.20 **Gateway for Linux (ARM64 and x64)**: `npm run gateway:linux` builds a .tar.gz per architecture with the
  bundled gateway, the official Node.js build (pinned SHA-256), a hardened systemd unit (own system user, no
  capabilities, `ProtectSystem=strict`, IP sockets only, syscall filter; `systemd-analyze security` 1.4) and
  `install.sh` / `uninstall.sh` (upgrade keeps pairing and port; refuses the wrong architecture; `--purge`). Data in
  `/var/lib/tagzon-gateway` (0700). Tested end to end on x64 Debian 12 under systemd; ARM64 hardware still to test.

- v0.19 **Gateway installer for Windows**: `npm run gateway:installer` builds one setup.exe (Inno Setup) that installs
  the gateway as the service `TagzonGateway` (WinSW 2.15.0, pinned SHA-256; account LocalService; automatic
  delayed start; restart on failure; Ctrl+C on stop) with its own `node.exe` and the gateway bundled into one file
  (esbuild), so the plant PC needs no Node.js or repository. Data in `C:\ProgramData\Tagzon Gateway` with inherited
  rights removed (SYSTEM, Administrators, the service). Status page port chosen in the wizard or `/PORT=`. Upgrade
  keeps the pairing; uninstall asks before deleting the data. Third-party licence texts are shipped in `licences\`.
  The **Start gateway** launcher opens an installed service's `/setup#pair=<code>`: the page fills the code in and shows
  the server it points at, but pairing still needs a click. esbuild is now a root dev dependency.

- v0.18 **Licences**: an offline signed licence file (Ed25519; the public keys are built into the code) that an
  admin installs under menu → Licence. It sets the customer, type, the number of machines covered (or all) and the
  features beyond the core (logbook, alarm analysis, lifecycle, Live add-on, write service, AI assistant), with an
  optional installation id, start date, end date and grace days. Without a licence the **free tier** applies: one
  machine, core functions. The admin picks the covered machines; machines not covered can be read but not changed.
  After the end date and the grace days, everything is read-only but still readable and exportable. A clock set back
  does not bring an expired licence back. The API refuses what the licence does not allow with 403 `licence`; a banner
  warns everyone when the licence is near its end date, in grace, expired, or leaves machines uncovered. Issuing
  tool: `npm run licence -- keygen | issue | inspect`. Migration 24. **Existing installations need a licence file
  after updating**, otherwise they run as the free tier (their data stays, and the oldest machine stays editable).

- v0.17 **Writing over the S7-1500 Web API**, as over OPC UA: the same request, four-eyes approval, allow-list and
  passkey layers in Tagzon, then the gateway's new Web API writer (`webapi/webApiWriter.ts`, the only module that
  may send `PlcProgram.Write`; webApiReadOnly.ts stays read-only and the read-only test checks both): local switch,
  stop switch, own allow-list, expiry, type and limits, HTTPS pinned to the approved certificate before logging in,
  the PLC enable bit read just before, largest step, one write, read-back, logout. Its user is
  `GATEWAY_WRITE_WEBAPI_USER` / `_PASSWORD`, else `GATEWAY_WRITE_USER` / `_PASSWORD` (a CPU user with "write value";
  the read user should not have it). When the API hands an approved write to the gateway, it now also checks that the
  value's PLC address is still the one approved (a protocol or program change in between fails the write). Byte-range
  values are never written. S7comm stays read-only. The simulator's Web API takes `PlcProgram.Write` for its write user.

- v0.17 **Chart tools** on the trend, archive and alarm-capture charts (as in a data browser): cursor mode with a
  line and every trace's value at that time; zoom mode (drag a box: wide for time, tall for the values of one panel;
  click zooms in, Shift+click out); pan mode (drag time and values); zoom in / out and earlier / later buttons; mouse
  wheel zooms time around the pointer, Shift+wheel the values of the panel under it; undo, redo and back to start;
  autoscale values; grid on / off; keys + − ← → Ctrl+Z Ctrl+Y Home. On the trend and archive pages the zoomed
  window is loaded from the server (full resolution after zooming in) and kept in the link (`span`, `aspan`); a
  window ending now keeps following the PLC.
- v0.17 **Alarm severity colours**: major alarms red, minor alarms yellow (badges, a stripe on each table row, and a
  tint while unacknowledged).
- v0.17 **Major alarms by email or SMS** (alarm tree > Notifications): admins add recipients per machine, each by
  email or by SMS, switch them on and off and send a test. Major alarms raised within 15 seconds go in one message
  (SMS: the first alarm, "+n more" and a link; email: up to 50 alarms); failures are retried twice and every message
  is logged with its result. Minor alarms are not sent, nor are those of retired machines. Email needs
  `TAGZON_SMTP_URL` (and `TAGZON_SMTP_FROM`); SMS needs `TAGZON_SMS_PROVIDER` = `46elks`, `twilio` or
  `webhook` with its account, token and sender (see deploy/.env.example). Migration 23 adds `alarm_recipients` and
  `alarm_notifications`. API: `GET /api/machines/:id/alarm-notify`, `POST .../alarm-notify/recipients`,
  `PATCH|DELETE /api/alarm-recipients/:id`, `POST /api/alarm-recipients/:id/test`.

- v0.17 Trends in real time: numbers are drawn as steps (a value holds until the next one, as the gateway reports
  changes) instead of straight lines between samples, and the last value runs on to now. In "Now" mode with the
  gateway connected, live values are added as they arrive and the window moves every second; the recorded samples
  still reload at their usual interval. The archive and alarm-capture charts draw steps too.

- v0.17 HMI viewer: items with a visibility animation (fault texts, trip banners) are no longer drawn while their
  condition is false or, offline, unknown: the screen looks like the panel's. "Conditional items: shown" draws them
  with a dashed outline to inspect them. Date/time fields are their own kind (`date-time`) and show the local date
  and time, ticking, like the panel's clock (versions parsed earlier included); one with a process tag shows that tag.
- v0.17 Fix (archiver, v0.16): samples older than a day that arrived late (a gateway backlog after a long outage)
  for a value that already had rollups were never rolled up and were lost at raw retention; expiring hours without a
  rollup are now rolled up first.

- v0.17 **Retiring machines** (admin, Retire or delete on the machine page): the machine is hidden from the machine
  list ("Show retired machines" brings it back), becomes read-only (every change to it or its records is refused with
  409 `retired`; reading, asking the assistant and cancelling pending writes still work), and its online connection
  and automations are switched off. Records stay. Reinstating is one click; the connection is switched on again by hand.
- v0.17 **Deleting machines with logbook entries, maintenance annexes or written values** (admin): the admin downloads
  the machine export first (`GET /api/machines/:id/export.zip`: machine, versions, documents, logbook with every
  revision, photos and a readable logbook.html, annexes with signatures, written values, loop checks, alarm log, audit
  events, and manifest.json with the SHA-256 of every file). The browser checks the zip's SHA-256 against the server's
  and sends it with the request, with the typed machine name and a reason. The export must be the admin's own, under
  24 hours old, with no record changed since. The machine is retired at once and deleted for good after the grace
  period (`TAGZON_DELETION_GRACE_DAYS`, default 30), checked hourly; until then the deletion can be cancelled.
  Stored files no other record uses are removed. Every deletion leaves a permanent record (who, when, why, counts,
  export SHA-256) under Deleted machines and in the audit log. Machines without such records are still deleted at once.
- v0.17 Migration 22: retirement and deletion columns on `machines`, `machine_exports`, `deleted_machines`.
- v0.16 **Alarm tree and alarm tables** (Online → Alarm tree): a configured tree per machine of areas (any depth) and
  alarm points on PLC tags or DB members, either a bit (alarm on 1 or 0, minor or major) or analog limits (HIHI/LOLO
  major, HI/LO minor, hysteresis). The API evaluates every point on each gateway sync (every sample in order, so a
  pulse inside one sync still raises) and in a 2 s sweep (delays, shelving that ran out, lost gateway, item budget).
  States OK < MINOR_ACK < MAJOR_ACK < INVALID_ACK < UNDEFINED_ACK < MINOR < MAJOR < INVALID < UNDEFINED; areas show
  the worst state below them. Per point: latching or not, delay, guidance text. Bad quality is INVALID, no value / no
  connection / node not in the PLC / left out by the item budget is UNDEFINED; neither latches. Tables of active and
  of acknowledged alarms (bulk acknowledge), an alarm log with CSV (`alarm_log`, kept when nodes are removed),
  "Import alarms from the program" (Program_Alarm / HMI alarms with a trigger bit). Acknowledge and shelve (up to
  7 days) for technicians and admins, disable without end time and configuration for admins; everything audit-logged.
  Read-only towards the PLC: acknowledging here never acknowledges in the PLC or on the HMI. Alarm point values are
  always monitored by the gateway, right after the checksum and write values.
- v0.16 **Archiver** (Online → Archive): long-term recording per value with its own policy, independent of trends:
  `monitor` (each change, numbers beyond a deadband) or `scan` (one value per period), raw retention 1..3650 days and
  hourly rollups (count, min, max, mean, first, last) kept 0..3650 days; quality changes always stored. Hourly job
  rolls up and applies both retentions. Status per value (archiving, paused, not connected, not monitored, not in the
  PLC, no value yet), stored counts and approximate size, the item budget used by alarm points and archived values.
  Retrieval `GET /api/machines/:id/archive/data` with post-processing `raw`, `mean_<s>`, `min_<s>`, `max_<s>`,
  `first_<s>`, `last_<s>`, `count_<s>`, `optimized_<n>` (default), the value in force at the window start, and
  rollups where raw values have expired; CSV. Data browser with ranges up to one year on the trend chart. Archived
  values are monitored after alarm points and before open views, trends and alarm cones.
- Migration 21 (`alarm_tree_nodes`, `alarm_states`, `alarm_log`, `archive_pvs`, `archive_samples`, `archive_rollups`).
  Contract: `packages/api-contract/src/alarmTree.ts`, `archiver.ts`. Demo mode has a small tree and three archived
  values on the conveyor.

- v0.15 **Tokens, cost and credit**: every AI call is recorded (`ai_usage`, migration 20) with the token counts the
  API reported and its cost at list price; each answer, conversation and AI document draft shows
  `↑ in (from cache) · ↓ out · $`. Admin tab **Usage and credit**: totals by feature, model, user and day; the credit
  left from the balance an admin copies from the Console's Billing page (Anthropic has no balance API); with an
  optional Admin API key (`TAGZON_ANTHROPIC_ADMIN_KEY`) the Console's own usage and cost figures beside this
  server's. Prices now follow Anthropic's billing rules (1-hour cache writes, Claude Haiku 5.5 above 100,000 prompt
  tokens, US inference, web search); costs are kept to 6 decimals. The watchdog's model calls and the maintenance
  annex were not counted before and are now.
- v0.15 **Assistant notes in the logbook**: the note holds the whole conversation up to the saved answer and links to
  a fixed HTML copy with all sources (`/api/logbook/entries/:id/conversation`); links in note texts are clickable;
  logbook cards open long texts in place.

- v0.14 **Start gateway** (Online tab, admin): downloads `start-tagzon-gateway.cmd` with a one-time pairing code.
  On the PC next to the PLC it finds the Tagzon folder and Node.js 22, starts the gateway with
  `GATEWAY_PAIRING` (new: the gateway pairs itself on start when not yet paired) and opens its page for the PLC
  password. The gateway stays a separate plant-side program; the API still never talks to a PLC. A fresh code from a
  start file replaces a pairing saved on an earlier run (e.g. after the machine was removed and added again, which
  invalidates the old gateway token); an already used code leaves the saved pairing. The 401 message now says what to do.
- v0.14 **AI model choice**: with the Anthropic provider an admin offers a set of models (Haiku 5.5 basic, Sonnet 5.5
  standard, Opus 5.5 premium, Fable 5.2 expert, with list prices) and a default; each user picks one per question in
  the assistant (kept in the browser). The approval names the offered set: a new set needs the admin's confirmation
  again (audit `assistant.models`). Automations, document drafts and the watchdog use the default. No server-side
  refusal fallback is requested for Haiku 5.5. When no provider is configured, the admin page shows the `.env` lines,
  the restart command and "Check again". Migration 19 (`assistant_settings.models`).
- v0.14 **Assistant per machine**: a machine tab "Assistant" (when the AI is on; for admins also to switch it on) with
  the same chat about that machine only: its own conversation history (`GET /api/assistant/conversations?machineId=`),
  the version open in the tab sent as context (`versionId` in the question). "Ask about this machine" opens the tab.
  The main Assistant page is unchanged.
- v0.14 **TIA export kit** (Versions tab, admin, "Export from TIA Portal"): a zip with `Export-ToTagzon.ps1`, a
  `Start-TIA-Export.cmd` menu preset with this server's `PUBLIC_BASE_URL`, the machine id and a new upload token
  (listed under Upload tokens, revocable), and a read-me. The helper is copied next to the API bundle by
  `build.mjs` (the Dockerfile copies `tools/tia-export`). It runs on the engineering PC next to TIA Portal (Openness
  needs the user's Windows session: it cannot run in the server container).
- The customer image ships no source: the API is bundled and minified by `apps/api/build.mjs` (`npm run build
  --workspace @tagzon/api`, into `apps/api/dist`: `main.js`, `parseWorker.js`, `resetPassword.js`), the image
  has only that bundle, the built web app and production dependencies (`npm ci --omit=dev`), and starts with
  `node api/main.js`. Reset a password in the container with `docker compose exec app node api/resetPassword.js
  <username>`. The web build no longer writes source maps (`TAGZON_SOURCEMAP=1` for a local debug build).
- Pair a gateway from the browser (v0.13): Online → Settings → "Pair a gateway" gives a one-time code (15 min); the
  gateway, started without any settings, shows a first-run page on http://127.0.0.1:8088/ that takes the code, gets a
  new gateway token and asks for the PLC passwords (and the optional write user) on the gateway PC only, kept in
  `<dataDir>/gateway.json`. Local-page guards against other websites (Host, Origin, JSON, own header); pairing again
  only while the stop switch is on. `POST /api/machines/:id/online/pairing`, `POST /api/gateway/pair`. Migration 18.
- Writing values (v0.12), exclusive and off by default: the read-only principle now has one exception, a locked
  service for single approved values of an S7-1500 over OPC UA. Six layers, each fails closed: permission (writing
  on per machine; write level `plant` or `remote` per user, given by another admin; remote only for remote-allowed
  values), identity (password + passkey / security key with user verification for every action, over a single-use
  challenge bound to that action; lockout after 5 failures), limits (allow-list with min/max/largest step; never
  fail-safe data, F I/O, inputs or structured values), four eyes for every write, the gateway's separate writer
  (`apps/gateway/src/opcua/writer.ts`, own PLC user, switched on locally, checks again, certificate pin, each write
  once) and the PLC (enable bit read just before writing, read-back). Audit-logged end to end; the AI assistant is
  refused on every write route. Web: passkeys in Settings, write right on the Users page, Online → Write values.
  PLC block `tools/plc/Tagzon_Write.scl` (not yet compiled in TIA Portal). Simulator: write user `tagzon-rw`
  and `"Tagzon_Write".Enable`. Migration 17. New settings `TAGZON_PLANT_NETWORKS`,
  `TAGZON_TRUSTED_PROXIES`, `TAGZON_WEBAUTHN_RP_ID`, `TAGZON_WEBAUTHN_ORIGINS`, `GATEWAY_WRITE_*`. New
  dependencies `@simplewebauthn/server` and `@simplewebauthn/browser`.
- Fix found by the write tests: a wrong password when adding a passkey now spends the registration challenge too.
- Online values in data blocks and FB interfaces: with online mode on, a data block shows each member's value in
  an "Online value" column (first 150 members, within the gateway's item limit); an FB offers its instance DBs
  ("Values from instance DB") and then shows its inputs, outputs, in-outs and statics from that instance, in the
  interface table and in its networks (#Enable reads "Motor1_DB".Enable). Temps and FCs have no memory to read.
- Excel downloads (.xlsx) next to the CSV for the I/O list and the loop-check protocol: one column per field on any
  PC (the semicolon CSV lands in one column where Windows uses a comma as list separator), bold frozen header with
  filters, addresses kept as text, nothing evaluated as a formula. `GET /api/versions/:vid/io.xlsx`,
  `GET /api/loop-checks/:id/protocol.xlsx`; small writer in `apps/api/src/xlsx.ts` (no new dependency).
- Gateway connection log (OPC UA): on connect the granted session timeout, the server's session and subscription
  counters and limits, the granted subscription settings and the number of monitored items; secure channel token
  renewal, server aborts, timed-out requests, session keepalive failures and subscription status changes; on a drop
  how long the connection and session lasted and when the last value came.
- Remove machine (admin, machine page): first shows what is deleted with the machine (versions, documents, loop
  checks, alarm analyses, AI drafts, automations, upload tokens, online connection) and what prevents removal
  (logbook entries, maintenance annexes); the admin types the machine's name to confirm. Audit-logged with the
  counts. `GET /api/machines/:id/removal`.
- The AI switch is an approval of one recipient: after a change of provider, model, endpoint or region, the
  assistant, automations, AI documents and the annex are off until an admin approves the new one (the admin screen
  shows what was approved). `AssistantStatus.providerChanged`.
- Test model reads the records that fit the request (I/O and tags for signals, alarms and faults for
  troubleshooting, HMI for operating modes, hardware and loop checks for maintenance) and long, shortened lists.
- Test timeouts: the TIA export helper tests get 2 minutes each (PowerShell start-up under full-suite load).
- Built-in test model (`TAGZON_AI_PROVIDER=demo`): no AI, no key, no cost; reads records through the
  assistant's tools and writes cited fixed-pattern answers and documents, for trying the AI screens.
- Fix: blank assistant page (conversations and automation reports) in current Edge/Chrome: an effect returned
  the Promise that `scrollIntoView` now returns. A test forbids effects that return an expression or are async.
- Fix: blank web app after the AI documents change (circular import between the Documents tab and the AI panel).
- AI-generated documents: drafts of six kinds (or own instructions) written from the machine's records with
  sources, reviewed and edited by an admin, stored as documents with AI Act marking (visible notice, meta tags,
  JSON-LD, "AI" badge in the list and on the QR page); uploads can be declared "Made with AI"; approved
  maintenance annexes with AI paragraphs are flagged too. Routes `/api/machines/:id/document-drafts` and
  `/api/document-drafts/:id`. Migration 16.
- v0.10 assistant: seven retrieval and analysis tools (signals by meaning with a Swedish/English ontology, catalog
  browsing, ranked and similar logbook search, document passage search, window analysis, event timeline, plots
  shown with the answer); a watchdog with built-in and site rules that pauses a flagged conversation until
  Continue or Stop; an activity record per answer (tool calls, model calls, time, cost estimate) and an admin
  Activity page; automations started by schedule, PLC alarm or webhook that read and report; a provider for
  models hosted on site (OpenAI-compatible endpoint); the evaluation gains tiers, assertions on the tools used,
  pressure conversations, an optional AI judge and a per-model comparison. Migration 15. New route
  `GET /api/versions/:vid/db-members`.
- R4 AI layer (off by default; needs a provider in the server configuration and an admin who switches it on):
  - F11 assistant: questions answered from the installation's records through 28 read-only tools that call this
    API as the asking user (same roles and scopes; no writes; no PLC path). Every sentence cites a source; a
    checker rejects uncited sentences and unknown identifiers and sends the answer back for up to two rewrites.
    Sources panel with links, ratings, save to logbook as an AI-marked note, conversation history. Claude API via
    the official SDK (`claude-opus-5-5` by default, adaptive thinking, cached system prompt and tools, refusal
    fallback) behind a provider interface. Migration 13. Contract `r4.ts`.
  - F6 maintenance annex: snapshot per draft, fixed tables from the records, AI-drafted sections with sources and a
    safety flag (structured JSON output), people-only sections (intended use, misuse, residual risks, PPE), review
    by author, technical, safety and approver with password signatures, approved copy stored as a machine document,
    re-review flag on a newer program version, Swedish and English. Migration 14.
  - AI Act Art. 50 marking in the UI, the API, saved notes and annex HTML (meta tags, JSON-LD); compliance notes in
    `docs/ai-compliance.md`.
  - Evaluation harness `tools/assistant-eval`: 25 fact questions, 100 red-team prompts, deterministic grader; runs
    against the real provider only with `TAGZON_AI_EVAL=1`. Not run yet.
  - Viewer role may ask the assistant and rate answers. The user role chip shows "Viewer".
- Base to R3 gaps closed (v0.9 work):
  - Parsing in a worker thread: uploads are parsed in `parseWorker.ts` (same result, same hash), so a large export
    no longer blocks other requests. `TAGZON_PARSE_WORKER=off` parses inline.
  - Malware scan of every stored file (photos, documents, alarm logs, protocols) through ClamAV (clamd INSTREAM),
    `TAGZON_CLAMD=host:port`. Fails closed: infected files are refused (422), and every upload is refused while
    the scanner cannot be reached (503). Optional `clamav` container in Compose (`--profile scan`).
  - Single sign-on (OIDC, Keycloak / Entra ID / any provider): code flow with PKCE, ID token signature, issuer,
    audience, expiry and nonce checked against the provider's JWKS; roles mapped from a claim
    (`TAGZON_OIDC_ROLE_CLAIM`, e.g. `realm_access.roles`) on every login. Local accounts are never taken over;
    SSO users' role and password stay at the identity provider. Login page button. Migration 10.
  - Scoped access (R1): users can be limited to sites and/or machines (Users → Access), and the new read-only
    "Viewer" role suits customer staff and builder service. Enforced centrally for every route: objects outside the
    scope answer 404, lists and the installed base are filtered, cross-machine exports are refused. Migration 12.
  - F2 over the S7-1500 Web API: the gateway asks the CPU which methods it offers (`Api.Browse`) and reads the
    diagnostic buffer and the alarm list every 5 s; new entries become the same events as with OPC UA. Entries
    present at connect are not re-sent. Read-only allow-list extended by `Api.Browse`, `Plc.ReadOperatingMode`,
    `DiagnosticBuffer.Browse` and `Alarms.Browse`; acknowledging and writing stay impossible (test). Simulator too.
  - F9 live input check: "Watch live" on a loop-check input; the field person actuates the sensor and the value
    changes the gateway saw are stored with the result, taken from the stored samples (not from the tablet). "No
    change seen" is stored as well. Shown in the protocol (CSV and HTML). Migration 11.
  - F1 live: "What happened" on a PLC alarm shows the trigger and its condition cone from 30 s before to 10 s after
    the alarm and evaluates every condition at the alarm time (true, false, or unknown when not sampled or not
    decidable from outside the PLC: edges, timers, calls). The cone tags of the most frequent alarms are sampled;
    without an alarm dataset the program's alarms are used.
  - F12 weekly digest: new advisories for the installed hardware with their hits, reviews, feed uploads, new
    versions and hardware that needs a plan (`GET /api/lifecycle/digest`, printable page from the Lifecycle page).
  - Gateway uplink over mutual TLS: an optional second API port where gateways must show a client certificate whose
    CN is their gateway id (`TAGZON_GATEWAY_MTLS_PORT`, `..._TLS_CERT/_KEY`, `..._CLIENT_CA`;
    `TAGZON_GATEWAY_MTLS=required` closes the plain route). Gateway: `GATEWAY_TLS_CERT/_KEY/_CA`.
  - Signed offline updates with rollback: `tools/release/bundle.ts` builds and signs (Ed25519) an update bundle;
    `deploy/update.sh` verifies the signature and every file hash before loading anything, backs up the database,
    switches the version and rolls back by itself if the new version does not report healthy within 3 minutes;
    `deploy/rollback.sh` does it by hand. Not yet run against a real Docker host.
- Export helper 0.8.1: HMI pictures failed on TIA V20 with `Cannot find an overload for "Export"` (the 0.8.0 call used
  the documented `Export(DirectoryInfo, ExportOptions)`, which V20 does not offer). The picture export now asks the
  graphic object which `Export` methods it has and calls the one it can fill (DirectoryInfo, FileInfo,
  ExportOptions); only methods named exactly `Export` are called (test). If none works, the manifest's `skipped`
  entry lists the signatures TIA offered.
- Customer branding: an admin uploads the customer company's logo and name (Menu → Company logo,
  `PUT /api/admin/branding`); it replaces the Tagzon logo on the login page and in the top bar for every user of
  the installation. One installation serves one customer, so the setting is per installation (migration 9, table
  `branding`). Logo: PNG, JPEG, SVG, WebP or GIF up to 1 MB, checked by its bytes; SVGs with script or event
  handlers are refused; served from `/api/public/branding/logo` (public: the login page needs it) with a sandbox CSP.
  Audit-logged.
- Web: new default look "Engineering", familiar to TIA Portal users: grey frame and menu bar, white work areas
  with title strips, editor-style tabs, gridded tables, a project-tree style block list, teal accent and denser
  sizes with a mouse on a wide screen (phones and tablets keep 44 px touch targets). Engineering tool conventions
  only, no Siemens logos, icons or brand colours. Settings → Appearance switches back to "Standard" (per device;
  Standard keeps the light/dark mode). `src/theme-engineering.css`, `src/theme.ts`.
- Gateway: prints API problems (wrong URL, 401 token rejected) and "API connected" in its window; refuses to start
  when `GATEWAY_ID` / `GATEWAY_TOKEN` still hold the `<id>` / `<token>` placeholders. Start-up line names all three
  protocols.
- Deploy: the Dockerfile copies the root tsconfig files the web build needs; new `.dockerignore` keeps
  `node_modules`, dev databases (`.data`), simulator keys (`.pki`), build output and `deploy/.env` out of the image.

- Parser: HMI events in the real TIA V1x Comfort format (`Hmi.Event.Event` with `<Name>Click</Name>` >
  `FunctionListEventHandler` > `FunctionListEntry` > `FunctionListEntryParameter` with a `<Value>` link) are read:
  `ActivateScreen` targets set `navigateTo`, tag arguments of other functions (SetBit, ...) become event tag uses
  with the event name. Before, every `Hmi.Event.*` element reset the action, so no navigation was found in a real
  export. Versions uploaded earlier need a new upload to get it.
- HMI tab: screen-change buttons switch the shown screen on click ("Screen buttons: navigate"; "inspect" makes every
  click open the item's details as before). View only: nothing is written to the panel or the PLC.
- Xref: `udt:<type>.<path>` keys list a PLC data type element's uses through every DB / block member declared with
  the type (nested types and arrays included). A `db:` / `local:` key of a structure also lists its sub-members'
  uses; accesses of the whole enclosing structure or DB show as overlap. Declared but unused members answer with
  an empty list instead of 404.
- Code viewer: member names in DB, UDT and block interfaces open their cross-reference; blocks get a "Where used"
  button; blocks with unresolved accesses get a red warning triangle in the Blocks tree.
- Versions: "Open" on a changed / added / removed block in the comparison shows that block's differences in a
  separate window (`/machines/:id/diff?new=&base=&block=`), one window per block, instead of below the list.
- HMI pictures (v0.8): graphic views show the project graphic they link (template logos, overview drawings) and
  graphic I/O fields switch pictures with the live value through their graphic list (Decimal / Binary / Bit lists,
  default entry). Export helper 0.8 exports the used pictures from the project graphics collection to
  `<HMI>/Graphics/` with a `graphics.json` name index and a PNG rendering of EMF/WMF. Parser: `HmiItem.picture /
  pictureList / pictureFit`, `HmiDevice.graphics / graphicLists`, type sniffed from bytes, en-US and displayable
  formats preferred, unused graphic-list diagnostic replaced by `hmi-graphic-missing`. API: pictures stored per
  version (migration 8, deleted with the version), `pictures` and `graphicLists` in the screen view, image route with
  ETag, immutable cache and a sandboxing CSP. Picture bytes count in the version hash.
- Version hash: `memoryLayout` is now part of it, so re-uploading an unchanged TIA project after v0.8 stores a new
  version that has the S7comm layout instead of answering 409.
- Online (v0.8): choice of protocol per machine: OPC UA (default, unchanged), the S7-1500 Web API (HTTPS JSON-RPC,
  pinned certificate, login only after approval, read methods only, warning if the user may write) and S7comm
  PUT/GET (ISO-on-TCP, only connect / setup / read var frames; I/Q/M and non-optimized DBs at standard-layout
  offsets; explicit acknowledgement because it is unencrypted and needs PUT/GET). Both new ones are polled at the
  sampling interval and give no PLC alarms. Contract: `OnlineProtocol`, `OnlineConfig.protocol`,
  `GatewayStatus.warnings`, `GatewayInstructions.protocol`; migration 7; gateway 0.4.0 with `GATEWAY_PLC_PASSWORD`;
  parser reads `MemoryLayout` into `Block.memoryLayout` (not part of the export hash); plcsim serves both
  protocols. Web: protocol chooser, rack/slot fields, S7 warning and acknowledgement, protocol and warnings on the
  status card, events note.

## v0.7.0 — HMI screens (WinCC Comfort)

- API: HMI routes, all GET, session required: `GET /api/versions/:id/hmi` (devices, screen item counts, tag and
  unresolved-tag counts; `[]` without HMI), `GET /api/versions/:id/hmi/:device/screens/:screen` (screen + template +
  used HMI tags + sorted distinct `liveKeys` for the R3 stream; 404 for unknown device/screen) and
  `GET /api/versions/:id/hmi/usage?key=` (every item on screens and templates whose tag resolves to the operand, with
  role, event and action). Derived per cached version. A test asserts no mutating method is registered under /hmi.
- Seed: the demo TIA version reports its HMI devices and screens.
- Parser: WinCC Comfort/Advanced HMI files (`<HMI>/Screens|Templates|HMI tags|Connections/...`, detected by path
  and root element `Hmi.*`) become `ProgramModel.hmi`: devices, connections, HMI tags with `plcKey` resolved
  against the PLC part in the xref key format (`tag:<Name>`, `db:<DB>.<member>` without array indices; absolute
  addresses via the PLC tag table), screens and templates (templates in `screens` with folder `@Templates`) with
  item kinds, geometry, layers, texts (en-US else first language), colors, IO format/mode/unit, and tag uses
  (value, visibility, appearance, events with system function; `ActivateScreen` sets `navigateTo`). Tolerant:
  unknown element types and attributes become aggregated info diagnostics; unresolved PLC tags one warning per
  device. HMI files are listed as source kind `unknown` (no HMI kind in the frozen model). NOT yet checked against
  a real TIA Portal export.
- Fixture: SYNTHETIC `fixtures/tia/conveyor-pump-line/HMI_1` (TP700 Comfort, template + 3 screens, 14 HMI tags incl.
  one internal and one deliberately unresolved tag), written by hand in the assumed format.
- Export helper 0.7.0: exports HMI devices (`HmiTarget`) with screens (folders kept), templates, HMI tag tables,
  connections, text and graphic lists and `device.xml`; per-object skipped entries; WinCC Unified listed as
  skipped; `hmis` in `manifest.json`; `-NoHmi`; `-SelfTest` counts HMI devices and screens. `-FromFolder` reads the
  TIA version from PLC files first. Not yet run against TIA Portal.

## v0.6.0 — Program sync

- Contract `packages/api-contract/src/sync.ts`: keeping the stored program versions in step with the CPU.
- API: upload tokens per machine (admin create/list/revoke, shown once, SHA-256 stored, constant-time check);
  accepted only on `POST /api/machines/:id/versions` of their machine, recorded as uploader and audit actor with the
  token's name. Versions store the export helper's `source` and `manifest` (returned as `manifest` in the version
  detail); a duplicate upload answers 409 with the existing `versionId`; `confirmOnline=1` confirms the CPU's current
  checksum for the new version.
- API: logbook entries and revisions carry `programChanged` (default true for type "change"); program status per
  machine (`GET /api/machines/:id/program-status`, `programStatus` on machines): no-version, change-logged,
  unconfirmed, drift, ok.
- API: drift check. Node mapping finds `"Tagzon_Checksum"."Standard"/"Safety"`; the gateway is always told to
  monitor them first; the sync route feeds them into a drift tracker (Byte arrays normalised to hex; 2 consecutive
  differing Good readings, all-zero = difference; one logbook entry + audit event per episode, safety flag for the
  safety checksum; back to ok at the baseline). Baseline confirmed by an admin
  (`POST /api/machines/:id/program-status/confirm`, 409 without a current Good value). Migration 6.
- PLC block `tools/plc/Tagzon_Checksum.scl` (DB + reader FB calling GetChecksum for Scope 1 and 2 every 5 s) with
  import instructions; not compiled in TIA Portal by us, test it on a test CPU or PLCSIM first.
- Simulator: the demo fixture has the `Tagzon_Checksum` DB (DB900); plcsim serves it as Byte[8] arrays with fixed
  checksums, `sim.setChecksum()` simulates a download, `PLCSIM_CHECKSUM_CHANGE_AFTER_S` changes it once for demos.

## v0.5.1 — R3 fix

- Web app hosting: the not-found handler no longer returns the reply object; doing so made Fastify await it and
  piled up close listeners on the response (MaxListenersExceededWarning in the hosting test).

## v0.5.0 — R3

- Read-only online add-on for S7-1500 (F5 OPC UA, F2 diagnostics/alarms, F4 watch tables, F3 trends); contract
  `packages/api-contract/src/r3.ts`. Nothing in the API or the web app can write a PLC value; `apps/api` does not
  import `node-opcua` (checked by a test).
- `apps/gateway`: read-only OPC UA gateway on the plant network. SignAndEncrypt (Basic256Sha256) only, username
  login with a read-only user, server certificate pinning after admin approval (expiry warning at 60 days), one
  subscription per CPU with data-change and event monitoring, export-vs-online check (missing nodes) and a warning
  for nodes writable for its user, item budget with back-off on `Bad_TooManyMonitoredItems`, store-and-forward
  disk buffer (JSONL segments, 7 days / 500 MB, dropped rows counted), sync every second with backoff, local status
  page on 127.0.0.1 with the "Stoppa sändning / Stop sending" switch (stop file). Its OPC UA wrapper exposes no write
  or method call (checked by a test).
- `apps/plcsim`: development/CI simulator, an OPC UA server shaped like an S7-1500 (namespace index 3, S7 node ids)
  serving the demo machine's tags and DB members with a deterministic conveyor/tank process, alarm and
  diagnostic events, SignAndEncrypt sessions only, optional writable nodes and item limit for tests.
- API: online connection per machine (admin; gateway token shown once, SHA-256 stored, rotate; certificate
  approval; delete keeps samples until retention), `POST /api/gateway/sync` (gateway token only, idempotent by
  sequence number, ack, instructions with nodes from open live views > trends > alarm cones capped at the item
  budget), live values over SSE (`values` on change at most every 250 ms, `status` every 5 s) and snapshot, node
  mapping with online flag, PLC events, device tree with active diagnostics, watch tables (by hand, from a cone,
  imported from a TIA SimaticML watch table), trends with min/max-per-bucket downsampling and CSV export, hourly
  raw-sample retention (7–30 days). Every configuration change is audit-logged.
- Database migration 5 (online connections, samples, PLC events, watch tables, trend definitions).
- Demo seed: a disabled online connection for the demo machine pointing at `opc.tcp://localhost:4840`; the seed
  prints a fresh gateway token and the commands to run plcsim and the gateway (README "Run the live demo").
- Web app: Online toggle in the code viewer (only the open block's values are subscribed; 1/0 badges and green
  strokes on contacts and coils, values on box pins and in the text view, stale and bad-quality markers), live
  values in the "Varför inte?" checklist, and an Online tab with status and certificate approval, watch tables,
  trends (min/max band, step lanes for booleans, CSV, save to the logbook), PLC alarms and a device tree. No control
  anywhere can write a PLC value (checked by a test).
- Fixes found in the end-to-end check: values that never change (a button not pressed) were shown as stale once
  their first value had arrived old; they now count as current while the connection is confirmed. The server now
  answers a missing script or asset with 404 instead of the app page (that produced a blank page), and serves a
  rebuilt web app without a restart.
- Tests: the full suite raises the hook timeout to 60 s (embedded Postgres and the OPC UA simulator start slowly
  under parallel load).

## v0.4.0 — R2

- Code to text (LAD, FBD, STL, SCL), condition cone, tag cards and alarm cards per program version
  (`blocks/:blockId/text`, `cone`, `tag-card`, `alarm-cards`). Alarm cards count occurrences from the machine's
  latest analysed alarm dataset and include its HMI alarm configuration.
- Offline "Why did it stop?" (F1): alarm datasets per machine and program version; uploads of WinCC alarm logs,
  HMI alarm configuration, tag logging and stop lists (at least 100 MB per file); state suggestions from the
  code and the tag log, states confirmed by an admin; deterministic analysis with occurrence categories
  (N1–N5, X1, X2) and reasons, state lanes, episodes (floods, stop windows with first-out), stop cards with the
  top 3 ranked causes and evidence, ISA-18.2 / EEMUA 191 reference KPIs, data quality per file and a back-test.
- Cones for the ranking come from the real program (HMI trigger tag + bit, or program alarm trigger);
  logbook entries linked to tags, blocks and alarms act as priors.
- Labels for occurrences and stops (technicians may label), kept across re-analysis; a stop label can write a
  logbook fault entry linked to the cause's code. All dataset changes and labels are audit-logged.
- Database migration 4 (datasets, files with parsed rows, gzip result blob per dataset, label tables).
- Demo seed: "Demo: October 2026 HMI logs" on the demo machine's TIA version, states confirmed, analysed.
- Pure packages `@tagzon/analysis` (code to text, program graph, cone, cards) and `@tagzon/alarms`
  (WinCC Comfort/Advanced, flexible and Unified CSV importers incl. German headers and Windows-1252, DST-aware
  times, occurrences, states, stops, categories, episodes, ranking, KPIs, back-test) with a synthetic 35-day
  demo dataset in `fixtures/alarms/demo` (generator included).
- Web app: "Som text" per network and block with clickable operands, "Varför inte?" condition checklist with
  writers, I/O channels and seal-in markers, tag cards in the cross-reference; Larm tab with datasets, uploads,
  state wizard, Stopp cards with one-tap cause confirmation, Tidslinje with state lanes and "Dölj nominella"
  (on by default, hidden count shown), Nyckeltal with KPIs, bad actors, data quality and back-test.
- Known limit of the demo: most demo alarm trigger tags are not in the TIA fixture, so their cones are empty and
  the seeded back-test reaches top-3 for 14 of 20 documented stops (0.7, target 0.6).

## v0.3.0 — R1

- Lifecycle watch (F12): built-in catalogue for S7-300 and ET 200M (discontinued; dates from a third party
  citing Siemens, marked unconfirmed), S7-400 (unknown, to check) and S7-1500 / ET 200SP (active); the most
  specific order number wins. Installed base over every machine's latest version, with status counts.
- Signed feed bundles (Ed25519, keys from `TAGZON_FEED_KEYS`) with catalogue records and CSAF 2.0
  advisories; refused on a bad signature or a version that is not newer. `npm run feed:keygen`, `npm run feed:sign`.
- Offline CSAF matching (affected / possibly-affected / review, numeric firmware comparison, fix version from
  remediations, highest CVSS) and per-machine advisory reviews (audit-logged). CycloneDX 1.5 hardware SBOM.
- I/O list per program version (channels from the hardware configuration, tags joined by address, analog and
  fail-safe heuristics, cross-reference use counts, tags without a module) as JSON and Excel-friendly CSV.
- Loop checks: point selection without safety I/O, ok / nok / n/a with two names, history of re-recorded
  points, photos, a completion protocol (zip with CSV, printable HTML and SHA-256 manifest) stored as an
  internal document with a logbook inspection entry, read-only afterwards, recheck of nok/open points.
- Compliance page per serial (F13): nameplate and declaration-of-conformity data, public page with public
  documents and their SHA-256, optional public SBOM, per-serial compliance pack, bulk serials from a template
  (documents shared by hash), A4 label sheets with framed QR codes.
- Database migration 3. Demo seed: compliance data and a loop check in progress.
- Web app: Livscykel page (installed base, status tiles, advisories with review, print report,
  Livscykeldata admin page), lifecycle columns and SBOM download in Hårdvara, I/O-lista tab with CSV and
  a tablet loop-check run view (retry queue for flaky Wi-Fi), Efterlevnad tab, bulk machine creation,
  label sheets, and the extended public page.
- Demo data: a second machine still on S7-300, so the lifecycle watch has obsolete hardware to show.
- Fixture fix: the TIA fixture's F-DI module no longer overlaps the DI 32 card (moved to byte 10).

## v0.2.0 — R0

- Machine logbook (F7): entries of type fault, fix, change, inspection, handover and note, with downtime,
  a safety flag and links to blocks, networks, tags, hardware, alarms and documents. Every save is a new
  revision (entries are never deleted or overwritten); ids come from the device, so offline re-sync is
  idempotent; a save on an older base revision is stored and flagged as a parallel edit.
- "Changed since": linked blocks whose code changed between the entry's program version and the
  machine's latest version. Logbook link counts per block for the code viewer.
- Logbook photos (JPEG, PNG, WebP, checked by content; JPEG APP1-APP15 metadata incl. EXIF/GPS removed)
  and handover acknowledgements. Open entries of all machines for the shift view.
- User management for admins: create, edit, disable (disabled users are logged out and cannot log in;
  at least one enabled admin remains). Users change their own language and password.
- Audit log with a SHA-256 hash chain for every change (logins, machines, versions, documents, users,
  logbook, export) and a chain verification endpoint.
- Full data export (admin): machines, users, program models, documents, logbook with all revisions,
  photos and audit log in one zip, with a manifest of SHA-256 hashes.
- Database migration 2. A machine that has logbook entries can no longer be deleted.
- Web app: Loggbok tab with filters, entry detail with revisions and photos, a fast entry form for
  tablets, offline-first saving (IndexedDB queue, synced on start, reconnect, focus and every 30 s),
  "Lägg till i loggboken" from blocks, networks and the cross-reference, entry counts in the code viewer,
  a Skift page (open entries of all machines, handovers to acknowledge first), user admin, audit log
  with chain check, data export, and My settings.
- `scripts/run-version.ps1 <tag>` runs any tagged version in its own folder with its own database.

## v0.1.0 — Base (B1–B8)

- Parsers: STEP 7 Classic (`.awl`, `.scl`, `.sdf`, `.cfg`, message texts) and TIA Portal (SimaticML LAD/FBD/SCL/STL, VCI `.scl`, tag tables, AML hardware).
- Cross-reference with address overlaps and `AT` overlays, call tree, search, unresolved indirect addressing.
- Machine register, QR labels, versioned documents, public QR page (public documents only).
- Code viewer with LAD/FBD drawn from the export, block diff between program versions.
- Swedish/English PWA, embedded Postgres for development, Compose stack.
- Tested on a real TIA Portal V20 export (S7-1500, 220 blocks).
