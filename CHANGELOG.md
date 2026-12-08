# Changelog

Each release is a git tag. Run any of them with `scripts/run-version.ps1 <tag>`.

## v0.1.0 — Base (B1–B8)

- Parsers: STEP 7 Classic (`.awl`, `.scl`, `.sdf`, `.cfg`, message texts) and TIA Portal (SimaticML LAD/FBD/SCL/STL, VCI `.scl`, tag tables, AML hardware).
- Cross-reference with address overlaps and `AT` overlays, call tree, search, unresolved indirect addressing.
- Machine register, QR labels, versioned documents, public QR page (public documents only).
- Code viewer with LAD/FBD drawn from the export, block diff between program versions.
- Swedish/English PWA, embedded Postgres for development, Compose stack.
- Tested on a real TIA Portal V20 export (S7-1500, 220 blocks).
