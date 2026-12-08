# Export recipes (B7, first draft)

What the customer exports from its own licensed engineering tool, and what Technician reads.
Upload the files as a folder or one `.zip`. Technician never reads programs from a PLC.

Steps marked *verify* must be checked against each tool version and get a parser fixture
before the recipe is given to a customer.

## STEP 7 Classic (V5.5, V5.6, V5.7)

| Data | How to export | File | Parser |
| --- | --- | --- | --- |
| Program (STL, and LAD/FBD as STL) | SIMATIC Manager: select the Blocks folder, *Generate Source*, all blocks, symbolic addresses on | `.awl` | `classic-stl-source` |
| SCL programs | The SCL sources already in the Sources folder: *Export Source* | `.scl` | `classic-scl-source` |
| Symbol table | Symbol Editor: *Symbol Table → Export*, format "System Data Format" | `.sdf` | `classic-symbols` |
| Hardware | HW Config: *Station → Export*, text format, with symbols | `.cfg` | `classic-hardware` |
| Message texts | *Options → Manage Multilingual Texts → Export* (*verify* columns) | `.txt`/`.csv` | `classic-message-texts` |

LAD and FBD networks are generated as STL in Classic sources, so Classic code is shown as STL.

## TIA Portal (V13 SP1 to V21)

| Data | How to export | File | Parser |
| --- | --- | --- | --- |
| Blocks and PLC data types (all languages) | Openness export helper (B6, not built yet) or the Version Control Interface workspace (V16+, *verify*) | SimaticML `.xml` | `simaticml-block`, `simaticml-type` |
| PLC tag tables | Same route as blocks | SimaticML `.xml` | `tia-tag-table` |
| Hardware | *Tools → Export CAx data* | `.aml` | `aml-hardware` |

"Generate source from blocks" covers SCL, STL, DB and UDT only, not LAD or FBD, so it is not enough on its own.
SIMATIC SD text (`.s7dcl`, `.s7res`, V20+) is not read yet.

## Rules

- The customer confirms it may share the export (contract) and exports with its own licence.
- Know-how protected blocks are shown with their interface only. Nothing is unlocked.
- Every export becomes a program version identified by the SHA-256 of its files.
