# PLC blocks: drift check (`Technician_Checksum.scl`) and write enable (`Technician_Write.scl`)

## Write enable (`Technician_Write.scl`, v0.12)

> **Not compiled in TIA Portal here** either. Compile and test it on a test CPU or in PLCSIM first.

Only needed when the customer wants Technician's write service (off by default). `"Technician_Write".Enable` is the
PLC program's own permission: the gateway reads it just before every write and refuses unless it is TRUE.

| Block | Purpose |
|---|---|
| `DATA_BLOCK "Technician_Write"` | `Enable` : `Bool` (read by the gateway, never written by it), `Remaining` : `Time` |
| `FUNCTION_BLOCK "Technician_WriteEnable"` | `Enable := KeySwitch AND NOT Stop AND NOT expired`; drops after `MaxOnTime` (default `T#30M`) until the key switch is turned off and on again |
| `DATA_BLOCK "Technician_WriteEnable_DB"` | Instance DB |

Import and generate like the checksum block below, call `"Technician_WriteEnable_DB"(KeySwitch := ..., Stop := ...);`
once per cycle with the on-site permission input and the conditions that forbid writing (E-stop chain open, local
mode, maintenance lock). In the OPC UA server: `"Technician_Write"` accessible but **not writable**; a second OPC UA
user (e.g. `technician-rw`) with write rights to exactly the values on Technician's allow-list; the read-only user
stays for reading. In Technician (admin, Online → Write values) set `db:Technician_Write.Enable` as the enable bit.

# Drift check (`Technician_Checksum.scl`)

> **Not compiled in TIA Portal here.** This source was written against the documented interface of
> `GetChecksum` but has not been imported, compiled or run in TIA Portal by us. Compile it and test it on a test
> CPU or in PLCSIM (Advanced) before it goes onto a production CPU. Check in particular: the instruction's exact
> name/version in your TIA Portal, that the hidden `Range`/`Subrange` parameters default to 0, and the status
> codes your firmware returns.

The block is added to the customer's program by the customer's engineer during the migration. Technician never
adds, changes or downloads PLC code, and the gateway only reads (apart from approved writes of the separate,
off-by-default write service, above).

## What it contains

| Block | Purpose |
|---|---|
| `DATA_BLOCK "Technician_Checksum"` | `Standard`, `Safety` : `Array[0..7] of Byte`; `StatusStandard`, `StatusSafety` : `Word` |
| `FUNCTION_BLOCK "Technician_ChecksumReader"` | Every `IntervalTime` (default `T#5S`, TON) calls `GetChecksum` with `Scope := 1`, waits for `Done`/`Error`, then `Scope := 2`. One job at a time. |
| `DATA_BLOCK "Technician_ChecksumReader_DB"` | Instance DB of the reader |

`GetChecksum` (documented interface): inputs `Scope` (UINT; 1 = standard blocks, 2 = safety blocks,
3 = text lists) and the hidden `Range`/`Subrange` (left at 0); outputs `Done`, `Busy`, `Error` (BOOL) and
`Status` (WORD); in/out `Checksum` (VARIANT, here `Array[0..7] of Byte`). The reader:

- copies the result into the DB only on `Done` (a running job never shows a half-written value);
- copies `Status` into the DB because it is only valid in the cycle it is output;
- keeps calling while the job is in progress (`16#7001` / `16#7002`);
- on `16#8091` for Scope 2 (not supported / no safety program) keeps `Safety` at `16#00` and records the status.

## Import

1. TIA Portal, project tree, the PLC > **External source files** > **Add new external file** > select
   `Technician_Checksum.scl`.
2. Right-click the source > **Generate blocks from source**.
3. Call the reader once per cycle, either in `Main` [OB1] or in a cyclic interrupt OB (e.g. OB30, 100 ms):
   SCL `"Technician_ChecksumReader_DB"();` or, in LAD/FBD, drag the FB in and pick the instance DB.
4. Compile (software, rebuild all).
5. **Full download** (Download to device > Software (all)). The checksum is recalculated on a full compile; after
   a partial download `GetChecksum` returns all zeros until the next full download, which Technician shows as
   drift ("partial download, no valid checksum").
6. In the OPC UA server settings make sure `"Technician_Checksum"` is accessible (DB attribute "Accessible from
   HMI/OPC UA" on its members), so the gateway can read `ns=3;s="Technician_Checksum"."Standard"` and `."Safety"`.
7. Export the project and upload it to Technician (the export helper in `tools/tia-export` does this), so the
   program record contains the DB and the gateway is told to read it.
8. In Technician: after TIA Portal's online/offline compare shows no difference, **confirm** the version
   (Program status > Confirm). From then on a changed checksum is reported as drift.

## Caveats (from the contract)

- We only compare the checksum with the value the CPU itself reported earlier (the confirmed baseline). Whether it
  equals the checksum shown in TIA Portal's CPU properties is not documented, so we never compare against a value
  from the project.
- A partial download resets the checksum to all zeros until the next full download: that counts as drift.
- The checksum tells that *something* in the standard or safety program changed, not what. Use the version
  compare in Technician after uploading a fresh export.
- Not covered: data values, hardware configuration, text lists (Scope 3 is not read), and anything that does not
  change the compiled program.
- The DB itself is part of the program: adding this block changes the checksum once (confirm after adding it).
