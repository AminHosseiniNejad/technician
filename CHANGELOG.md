# Changelog

Each release is a git tag. Run any of them with `scripts/run-version.ps1 <tag>`.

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
