# Technician (base product)

Migration handover record for machines LogiPulse moves from S7-300/400 to S7-1500/1200:
the machine's PLC code, program versions and documents in one place, on a tablet, in Swedish
or English, on the customer's own server. Read-only by design: nothing here talks to a PLC.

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

- No code that writes to, forces, stops or uploads from a PLC. The product only reads exported files.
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

## Not in the product yet

Keycloak, tenancy and row-level security (still local users and sessions); online loop check (F9 online part);
program graph and alarm analysis (R2); online values (R3); AI (R4).
Parsing runs in the request thread; move it to a worker before very large exports.
