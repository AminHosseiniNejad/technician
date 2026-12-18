# HMI_1 — SYNTHETIC

SYNTHETIC — written by hand in the format we expect from TIA Portal Openness; to be replaced/validated with a real
V20 export.

Nothing in this folder comes from TIA Portal. It is a TP700 Comfort panel (800×480) in the SimaticML shape the
Technician parser assumes (see `packages/parser/src/tia/hmi.ts`), mapped onto the real PLC_1 tags and DBs of this
fixture:

- `device.xml` — device type and order number, as the export helper writes it (Technician's own format).
- `Connections/HMI_Connection_1.xml` — one connection to PLC_1.
- `HMI tags/Default tag table.xml` — 14 HMI tags: symbolic PLC tags (`Motor_Run`, `Start_PB`, ...), DB members
  (`"Plant_Data".Conveyor.Running`, unquoted `Plant_Data.Pump_Speed`), one absolute address (`%IW64`), one internal
  tag (`Operator_Note`) and one deliberately unresolved PLC tag (`Valve_Cmd`, not in the PLC program).
- `Templates/Template_1.xml` — header with title text and a date/time field.
- `Screens/Start.xml`, `Screens/Process/Pump.xml`, `Screens/Alarms.xml` — overview, pump detail, alarm view.

Files are UTF-8 with BOM and LF line endings (README: UTF-8, no BOM). The parser does not read the `ID`
attributes, so they need not be consistent.
