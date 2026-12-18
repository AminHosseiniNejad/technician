# TIA Portal export helper (`Export-ToTechnician.ps1`)

Exports a TIA Portal project's program blocks, PLC data types, PLC tag tables and hardware (AML) and uploads
them to Technician as a new program version. It replaces the manual export steps in `docs/export-recipes.md`.

> **Status:** the TIA Portal Openness part (`-ProjectPath`, `-Attach`, `-SelfTest`, project archives in
> `-WatchFolder`) is written from Siemens' documented Openness API but **has not yet been run against TIA Portal**.
> Test it on the engineering PC with `-SelfTest` first, then with `-NoUpload`, before using it for real.
> Packaging (`-FromFolder`), upload and the watch loop are tested automatically.

## What it never does

The helper only reads. It never saves, compiles, goes online, downloads to or uploads from a PLC, and never
deletes or changes anything in the project. Projects it opens itself are closed without saving; with `-Attach`
the user's project stays open as it was. Archives are retrieved into a temporary folder, which is removed
afterwards. The test suite checks the script for forbidden calls.

## Prerequisites on the engineering PC

1. TIA Portal V18, V19 or V20 with the **TIA Openness** option installed (part of the TIA Portal setup).
   V20 is used when several versions are installed, unless the project is `.ap19`/`.zap19` (then V19), or
   `-TiaVersion V19` is given.
2. The Windows user is a member of the local group **Siemens TIA Openness**
   (Computer Management → Local Users and Groups → Groups). **Sign out and in** after adding.
3. 64-bit Windows PowerShell 5.1 (the normal "Windows PowerShell", not "(x86)").
4. The first time the script uses Openness, TIA Portal shows an **Openness access confirmation**.
   Choose **Yes to all** for this script (PowerShell) so unattended runs are not blocked.
5. If scripts are blocked: `Unblock-File .\Export-ToTechnician.ps1`, or run with
   `powershell -ExecutionPolicy Bypass -File .\Export-ToTechnician.ps1 ...`.

## Upload token

In Technician: **Machine → Versioner → Uppladdningstoken**, create a token (e.g. "Engineering PC line 1").
It is shown once. It can only upload program versions for that one machine and can be revoked there.
Note the machine id shown with it.

Give the token with `-Token`, or better in the environment variable `TECHNICIAN_UPLOAD_TOKEN` (the script never
prints or logs it):

```powershell
[Environment]::SetEnvironmentVariable('TECHNICIAN_UPLOAD_TOKEN', '<token>', 'User')
```

## Usage

Check the PC first (nothing is exported or uploaded):

```powershell
.\Export-ToTechnician.ps1 -SelfTest -ProjectPath 'D:\Projects\Line1\Line1.ap20' -ApiUrl https://technician.example.com
```

Export a project or a project archive and upload:

```powershell
.\Export-ToTechnician.ps1 -ProjectPath 'D:\Projects\Line1\Line1.ap20' -ApiUrl https://technician.example.com -MachineId <id>
.\Export-ToTechnician.ps1 -ProjectPath 'D:\Archive\Line1_2026-12-01.zap20' -ApiUrl https://technician.example.com -MachineId <id> -Label 'After commissioning'
```

Export the project open in a running TIA Portal (the open project is not closed or saved; unsaved edits in the
open project are exported as they are):

```powershell
.\Export-ToTechnician.ps1 -Attach -ApiUrl https://technician.example.com -MachineId <id>
```

Upload and confirm that the CPU runs this version. Only use `-ConfirmOnline` right after TIA Portal's
online/offline compare showed project and CPU are equal; the script asks before sending it (`-Force` skips the
question for unattended runs):

```powershell
.\Export-ToTechnician.ps1 -Attach -ApiUrl https://technician.example.com -MachineId <id> -ConfirmOnline
```

Package an existing export folder (or a `.zip` of one) without TIA Portal:

```powershell
.\Export-ToTechnician.ps1 -FromFolder 'D:\Exports\Line1' -ApiUrl https://technician.example.com -MachineId <id>
.\Export-ToTechnician.ps1 -FromFolder 'D:\Exports\Line1' -NoUpload -OutDir 'D:\Exports\out'
```

Watch a folder for new or changed project archives:

```powershell
.\Export-ToTechnician.ps1 -WatchFolder 'D:\octoplant\Line1' -Pattern '*.zap20' -IntervalSeconds 300 -ApiUrl https://technician.example.com -MachineId <id>
```

Other options: `-OutDir` (default a new folder under `%TEMP%\technician-tia-export`), `-Label` (default
"&lt;project&gt; &lt;date time&gt;"), `-NoUpload`, `-SettleSeconds` (watched files must be unchanged this long,
default 30), `-StateFile`. Full help: `Get-Help .\Export-ToTechnician.ps1 -Full`.

### Output

`<OutDir>\export\` holds the exported files, laid out the way Technician reads them:

```
PLC_1/Program blocks/<group>/<subgroup>/<block>.xml
PLC_1/PLC data types/<group>/<type>.xml
PLC_1/PLC tags/<table>.xml
PLC_1/Software units/<unit>/Program blocks/...      (S7-1500 software units)
HMI_1/Screens/<folder>/<screen>.xml                 (WinCC Comfort/Advanced, v0.7)
HMI_1/Templates/<folder>/<template>.xml
HMI_1/HMI tags/<folder>/<table>.xml
HMI_1/Connections/<connection>.xml
HMI_1/Text lists/<list>.xml, HMI_1/Graphic lists/<list>.xml
HMI_1/device.xml                                     (device type and order number; written by the helper)
HMI_1/Graphics/<picture>.<ext>, graphics.json        (0.8: pictures the screens and graphic lists use)
Hardware/<project>.aml
manifest.json
```

plus `<project>-<timestamp>.zip` (what is uploaded) and `export.log`. Names with characters Windows does not
allow in file names are written with `_`; very long names and group paths are shortened with a short hash.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Uploaded; or "no change since version X" (the same export is already stored); or `-NoUpload` done |
| 1 | Usage, TIA Portal or export error (see `export.log`) |
| 2 | Upload failed (network, server error) |
| 3 | Upload token refused (401/403): wrong, revoked or for another machine |

## Watch mode with Task Scheduler

Create a task that starts at logon (Openness needs the user's session and group membership) and keeps running:

- Program: `powershell.exe`
- Arguments: `-NoProfile -ExecutionPolicy Bypass -File "C:\Tools\tia-export\Export-ToTechnician.ps1" -WatchFolder "D:\octoplant\Line1" -Pattern "*.zap20" -IntervalSeconds 300 -ApiUrl https://technician.example.com -MachineId <id> -OutDir "D:\TechnicianExport"`
- Run only when the user is logged on; the token in the user's `TECHNICIAN_UPLOAD_TOKEN` variable.

Processed files are remembered by path, size and last write time in
`%LOCALAPPDATA%\Technician\tia-export\watch-<hash>.json` (or `-StateFile`), so each archive version is exported
once. A failed export is retried on the next polls, at most three times per file version.

For a one-off scheduled export instead (e.g. nightly), schedule `-ProjectPath` with the newest archive.

## With octoplant or other version control

Let the version-control system put the project where the helper can see it, then point `-WatchFolder` at it:

- octoplant (or similar): configure a job / check-out that writes the released project **archive** (`.zap20`) to
  a fixed working folder whenever a new version is checked in. Each new or changed archive becomes a new
  Technician version.
- If the system already exports SimaticML/AML files to a folder, watch that folder with a `-Pattern` matching
  the export folders (or `.zip` files of them): folders and `.zip` files are packaged directly, without
  TIA Portal.

Technician answers "no change since version X" when byte-identical files are uploaded again. Note: a fresh
TIA Portal export carries its own export timestamp in every file, and `manifest.json` carries `exportedAt`, so
whether a re-export of an unchanged project is recognised as "no change" depends on Technician ignoring those
(to be confirmed).

## What is not exported

- **Know-how protected blocks**: skipped and listed in `manifest.json` ("know-how protected"). Nothing is unlocked.
- **System blocks** (e.g. Program resources, generated F-system blocks): listed as "system block".
- **Blocks whose export fails** (typically inconsistent blocks that need a compile, which the helper never does):
  listed with TIA Portal's error message. Compile in TIA Portal yourself and export again if needed.
- **Safety program**: F-blocks are exported like other blocks where TIA Portal allows it; Technician shows safety
  details display-only. Safety signatures and settings are not changed or validated.
- WinCC Unified HMI devices (listed as skipped), screen pop-ups and slide-ins, faceplate types, HMI alarms,
  recipes and scripts. Drives, technology objects, watch tables and SIMATIC SD (`.s7dcl`) files are not exported.

## HMI screens (v0.7)

Each HMI device whose software is a **WinCC Comfort/Advanced** `HmiTarget` (Comfort panels, Mobile panels,
WinCC RT Advanced) is exported next to the PLCs (see *Output*): screens with their folders, screen templates, HMI tag
tables, connections, text and graphic lists, plus `device.xml` with device type and order number. A part that
fails is listed in `manifest.json` `skipped` with the reason; the rest is still exported. `manifest.json` has an
extra field `hmis: [{ name, screens, tagTables, graphics }]`.

**Pictures (0.8).** After the screens and lists, the helper collects every picture they link (`<Picture>` links of
graphic views and graphic list entries), exports each one from the project graphics collection
(`Project.Graphics`, read-only `Export`) and copies the en-US variant (else the first) to `HMI_1/Graphics/` under a
safe file name; `graphics.json` maps each file back to the real graphic name. EMF/WMF pictures, which browsers cannot
show, get a PNG rendering next to them (System.Drawing on the engineering PC; the only `.Save(` in the script, on that
bitmap). A picture that is not found or not exportable is listed in `skipped`. Since 0.8.1 the helper does not
assume one `Export` signature (0.8.0's `Export(DirectoryInfo, ExportOptions)` does not exist in TIA V20): it asks the
graphic object for its `Export` methods and calls the one whose parameters it can fill (a folder, a file, export
options), and only methods named `Export`. If none works, `skipped` lists the signatures TIA offered: send that line
to support. Until then, copy the pictures into `HMI_1/Graphics/` by hand, named like the graphic (`<name>.png`); the
upload takes them the same way. `-NoHmi` leaves HMI devices out (with `-FromFolder`: leaves
HMI device folders out of the zip). `-SelfTest` also counts HMI devices, screens and tag tables.

**WinCC Unified is not supported yet** (listed as skipped).

Technician shows the screens display-only: buttons and input fields never act, nothing is written to the HMI or
the PLC. HMI tags are matched to the PLC program's tags and DB members for live values and cross-references.

> **Status:** the HMI export has not been run against TIA Portal, and Technician's HMI parser was written
> against a hand-made sample (`fixtures/tia/conveyor-pump-line/HMI_1`), not a real export. Unknown screen object
> types and attributes are shown as info messages on the version, so the first real export shows what is missing.

**What to send us from the first real export:** on the PC with the TIA Portal V20 test project (with a Comfort
panel) run

```powershell
.\Export-ToTechnician.ps1 -SelfTest -ProjectPath 'D:\Projects\Test\Test.ap20'
.\Export-ToTechnician.ps1 -ProjectPath 'D:\Projects\Test\Test.ap20' -NoUpload -OutDir 'D:\TechnicianExport\hmi-test'
```

and zip the whole output folder (`D:\TechnicianExport\hmi-test`: `export\`, the zip, `export.log`,
`cax-export.log` if present) and send it together with the self-test output and a screenshot of one or two
screens in TIA Portal. Use a test project: the export contains the full program.

## Checklist for the first run on the TIA PC

1. `-SelfTest` without project: 64-bit, Openness found, group membership PASS.
2. `-SelfTest -ProjectPath <.ap20>`: project opens, PLC and block counts look right; TIA Portal closes again.
3. `-SelfTest -ProjectPath <.zap20>`: archive retrieves; the temp folder under `%TEMP%\tia-retrieve-*` is removed.
4. `-ProjectPath <.ap20> -NoUpload`: compare `export\` with a manual export (group folders, data types, tag tables,
   `Hardware\*.aml`), check `manifest.json` skipped list. Check the project file's last write time did not change.
5. `-Attach -NoUpload` with the project open in TIA Portal: the project stays open and unchanged.
6. Upload to a test machine; upload the same `export\` folder again with `-FromFolder`: "no change since
   version X". Then re-export the unchanged project and upload: note whether Technician sees it as a change.
7. Watch mode with a test folder: one export per new archive.
8. With an HMI device: `export\HMI_1\Screens\...` and `HMI tags\...` exist, `manifest.json` `hmis` counts match
   the project tree, `skipped` lists anything that failed.
