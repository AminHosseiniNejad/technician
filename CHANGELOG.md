# Changelog

Each release is a git tag. Run any of them with `scripts/run-version.ps1 <tag>`.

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
- Pure packages `@technician/analysis` (code to text, program graph, cone, cards) and `@technician/alarms`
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
- Signed feed bundles (Ed25519, keys from `TECHNICIAN_FEED_KEYS`) with catalogue records and CSAF 2.0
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
