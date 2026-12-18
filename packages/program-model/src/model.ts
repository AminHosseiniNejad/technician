/**
 * Program model, IR v1.
 *
 * The parser turns each customer export (STEP 7 Classic or TIA Portal) into one
 * ProgramModel. It is stored as versioned JSON per program version. Every other
 * part of the product (cross-reference, code viewer, diff, later the program
 * graph) reads only this model, never the raw export.
 *
 * Contract rules:
 * - Additive changes only inside v1 (new optional fields). Anything else bumps
 *   PROGRAM_MODEL_VERSION and needs a migration.
 * - Addresses are always normalised to IEC/English form (see address.ts):
 *   %I0.0, %QW4, %MD10, %DB10.DBX2.1, %T5, %C3. German mnemonics (E/A/PE/PA)
 *   are converted by the parser.
 * - Nothing here is ever written back to a PLC.
 */

export const PROGRAM_MODEL_VERSION = '1' as const;

export type SourceTool = 'step7-classic' | 'tia-portal';

export type SourceFileKind =
  | 'simaticml-block' // TIA Openness block export (XML)
  | 'simaticml-type' // TIA Openness UDT export (XML)
  | 'tia-tag-table' // TIA Openness PLC tag table (XML)
  | 'tia-alarm-texts' // TIA/WinCC alarm text export
  | 'aml-hardware' // AutomationML / CAx export (TIA hardware)
  | 'classic-stl-source' // STEP 7 Classic .awl source (code blocks, DBs, UDTs)
  | 'classic-scl-source' // STEP 7 Classic .scl source
  | 'classic-symbols' // STEP 7 Classic .sdf symbol table
  | 'classic-hardware' // STEP 7 Classic HW Config .cfg
  | 'classic-message-texts' // STEP 7 Classic "Export texts"
  | 'unknown';

export interface SourceFile {
  /** Path inside the uploaded export, forward slashes. */
  path: string;
  kind: SourceFileKind;
  sha256: string;
  bytes: number;
}

export interface ProgramModel {
  modelVersion: typeof PROGRAM_MODEL_VERSION;
  source: {
    tool: SourceTool;
    /** e.g. "STEP 7 V5.6", "TIA Portal V18" when the export says so. */
    toolVersion?: string;
    files: SourceFile[];
  };
  plc: PlcInfo;
  blocks: Block[];
  tags: Tag[];
  hardware: HardwareItem[];
  alarms: AlarmText[];
  /**
   * HMI devices (WinCC Comfort/Advanced) exported from the same TIA project, when the export contains them.
   * Optional: versions stored before v0.7 have none.
   */
  hmi?: HmiDevice[];
  diagnostics: ParseDiagnostic[];
}

export interface PlcInfo {
  name?: string;
  /** CPU order number, normalised without inner spaces: 6ES7315-2AH14-0AB0 */
  cpuOrderNumber?: string;
  firmware?: string;
}

// ---------------------------------------------------------------- blocks

export type BlockKind = 'OB' | 'FB' | 'FC' | 'DB' | 'UDT' | 'SFB' | 'SFC';

export type Language = 'LAD' | 'FBD' | 'STL' | 'SCL' | 'GRAPH' | 'DB' | 'UDT' | 'unknown';

export interface Block {
  /**
   * Stable id inside one model: kind + number when the number is known
   * ("FB10", "DB3"), otherwise kind + ":" + name ("UDT:MotorData").
   * Use blockId() to build it.
   */
  id: string;
  kind: BlockKind;
  number?: number;
  name: string;
  title?: string;
  comment?: string;
  language: Language;
  author?: string;
  family?: string;
  version?: string;
  /** Know-how protected: only the interface is shown, networks stay empty. */
  protected: boolean;
  /** F-block (fail-safe). Display only, never bound for writing. */
  safety: boolean;
  /** Instance DB: id or name of the FB / SFB / UDT it is an instance of. */
  instanceOf?: string;
  /**
   * TIA "Optimized block access" (optimized) or standard S7 layout. Classic blocks are always standard and leave it
   * unset; TIA exports before this field leave it unset too (treat as unknown). Only standard DBs have absolute
   * offsets, so only they can be read with S7comm (PUT/GET).
   */
  memoryLayout?: 'optimized' | 'standard';
  interface: InterfaceSection[];
  networks: Network[];
}

export type SectionName =
  | 'Input'
  | 'Output'
  | 'InOut'
  | 'Static'
  | 'Temp'
  | 'Constant'
  | 'Return'
  /** Members of a global DB or UDT. */
  | 'None';

export interface InterfaceSection {
  section: SectionName;
  members: Member[];
}

export interface Member {
  name: string;
  /** As written in the source: Bool, Int, "MotorData", Array[0..9] of Real, FB10 ... */
  datatype: string;
  /** Classic absolute offset when known, e.g. "2.1". */
  offset?: string;
  initial?: string;
  comment?: string;
  /**
   * Overlay (`x AT y`, TIA): name of the sibling member whose memory this one
   * shares. A write to either changes both.
   */
  at?: string;
  /** Struct / UDT / multi-instance members when expanded. */
  members?: Member[];
}

export interface Network {
  /** 1-based, as shown in the editor. */
  index: number;
  title?: string;
  comment?: string;
  language: Language;
  body: NetworkBody;
  /**
   * Every operand access and call in this network, filled by the parser.
   * The cross-reference is built only from these.
   */
  accesses: Access[];
}

export type NetworkBody = TextBody | GraphBody;

/** STL, SCL and GRAPH-as-text: source text of the network. */
export interface TextBody {
  kind: 'text';
  text: string;
}

/** LAD / FBD as a graph of parts and wires (from SimaticML FlgNet). */
export interface GraphBody {
  kind: 'graph';
  parts: Part[];
  wires: Wire[];
}

export interface Part {
  uid: string;
  /**
   * SimaticML part name: Contact, Coil, SCoil, RCoil, PContact, NContact,
   * A (and), O (or), X (xor), Move, Add, TON, TOF, TP, CTU, Eq, Gt, ...
   * or "Call" for block calls.
   */
  name: string;
  negated?: boolean;
  /** Pins that are negated (FBD inverted inputs), by pin name. */
  negatedPins?: string[];
  /** Box instruction template value, e.g. data type "Int" or input card "2". */
  templateValues?: Record<string, string>;
  /** For name === "Call": the called block and optional instance. */
  call?: CallInfo;
  /** Instance of an instruction box (TON, CTU, ...): "Run_Timer_DB" or #Run_Timer. */
  instance?: Operand;
}

export interface CallInfo {
  /** Called block as written: "Motor_FB" or FB10. */
  block: string;
  blockKind?: BlockKind;
  /** Instance DB or multi-instance, as written: "Motor_1_DB" or #Motor1. */
  instance?: Operand;
}

export interface Wire {
  uid: string;
  from: Endpoint;
  to: Endpoint[];
}

export type Endpoint =
  | { kind: 'powerrail' }
  | { kind: 'pin'; part: string; pin: string }
  | { kind: 'operand'; operand: Operand }
  | { kind: 'openbranch' };

// ---------------------------------------------------------------- operands

export type OperandKind =
  /** Global symbol from the tag/symbol table: "Motor_Run" */
  | 'symbol'
  /** Absolute address: %I0.0, %MW10, %DB10.DBX0.0, %T5 */
  | 'address'
  /** Member of a global or instance DB: "DB_Motor".Speed / DB10.Speed */
  | 'db-member'
  /** Block-local: #Start, #Motor1.Running */
  | 'local'
  /** Constant: TRUE, 16#FF, T#5s, 3.14, 'text' */
  | 'literal'
  /** Not statically resolvable: pointers, ANY, OPN DB[MW], PEEK/POKE, VARIANT, DB_ANY. */
  | 'indirect'
  /** Block reference (as call target or block parameter): FC5, "Pump_FC" */
  | 'block';

export interface Operand {
  /** Text exactly as it appears in the source, for display. */
  raw: string;
  kind: OperandKind;
  /** symbol / local / db-member: the name path, without quotes or #: Motor_Run, Motor1.Running */
  name?: string;
  /** address: normalised address (see normalizeAddress). */
  address?: string;
  /** db-member: the DB name or "DB10". */
  db?: string;
}

export type AccessKind = 'read' | 'write' | 'readwrite' | 'call' | 'open';

export interface Access {
  operand: Operand;
  kind: AccessKind;
  /** Line (1-based) inside the network text, for text bodies. */
  line?: number;
  /** Part uid for graph bodies. */
  part?: string;
  /**
   * True when this place may access memory the parser cannot name
   * ("unresolved: may write here"). Always shown to the user.
   */
  unresolved?: boolean;
  /** Short reason for unresolved accesses: "STL pointer", "OPN DB[MW]", "ANY pointer", ... */
  note?: string;
}

// ---------------------------------------------------------------- tags, hardware, alarms

export interface Tag {
  name: string;
  /** Normalised address; absent for optimised TIA tags without one. */
  address?: string;
  datatype: string;
  comment?: string;
  /** TIA tag table name, or "Symbols" for Classic. */
  table?: string;
}

export type HardwareType = 'cpu' | 'io' | 'cp' | 'ps' | 'im' | 'fm' | 'drive' | 'hmi' | 'other';

export interface HardwareItem {
  id: string;
  name: string;
  type: HardwareType;
  /** Normalised order number without inner spaces: 6ES7321-1BL00-0AA0 */
  orderNumber?: string;
  firmware?: string;
  /** Station / device name the item belongs to. */
  station?: string;
  rack?: number;
  slot?: number;
  subslot?: number;
  parentId?: string;
  /** I/O ranges: start byte and length in bytes. */
  addresses?: { area: 'I' | 'Q'; start: number; length: number }[];
  /** PROFINET device name / PROFIBUS address, if any. */
  networkAddress?: string;
  comment?: string;
}

export interface AlarmText {
  id: string;
  text: string;
  language?: string;
  /** Block that raises it (ALARM_S/ALARM_8P instance or Program_Alarm). */
  block?: string;
  alarmClass?: string;
  /** Trigger tag when the export names it. */
  trigger?: Operand;
}

// ---------------------------------------------------------------- HMI (v0.7, WinCC Comfort/Advanced)

/**
 * One HMI device (operator panel) as exported with TIA Portal Openness. Technician only displays it:
 * buttons and input fields never act, and nothing is ever written to the HMI or the PLC.
 */
export interface HmiDevice {
  /** Device name in the project, e.g. "HMI_1". */
  name: string;
  /** e.g. "TP1200 Comfort", when the export says so. */
  deviceType?: string;
  orderNumber?: string;
  /** Screen resolution in pixels (screens may override). */
  width?: number;
  height?: number;
  startScreen?: string;
  connections: HmiConnection[];
  tags: HmiTag[];
  screens: HmiScreen[];
  /**
   * Pictures of the project graphics collection used by this device (v0.8): metadata only, the image bytes are
   * stored next to the version. Absent in exports without a Graphics folder (export helper before 0.8).
   */
  graphics?: HmiGraphic[];
  /** Graphic lists (value -> picture), for graphic I/O fields (v0.8). */
  graphicLists?: HmiGraphicList[];
}

export interface HmiGraphic {
  /** Name in the project graphics collection, as screen items link it. */
  name: string;
  /** Sniffed from the bytes: image/png, image/jpeg, image/gif, image/bmp, image/svg+xml, image/x-icon, image/webp, image/emf, image/wmf. */
  mime: string;
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
  /** File inside the export the bytes came from (not part of the version identity). */
  path: string;
}

export interface HmiGraphicList {
  name: string;
  /** Decimal: value ranges; Binary: 0 / 1; Bit: entry of the lowest set bit number. */
  listRange: 'decimal' | 'binary' | 'bit';
  entries: HmiGraphicListEntry[];
}

export interface HmiGraphicListEntry {
  from?: number;
  to?: number;
  /** Shown when no other entry matches. */
  isDefault?: boolean;
  picture?: string;
}

export interface HmiConnection {
  name: string;
  /** PLC the connection points to ("PLC_1"), when known. */
  plcName?: string;
}

export interface HmiTag {
  name: string;
  /** HMI tag table. */
  table?: string;
  dataType?: string;
  /** HMI connection name; absent = internal tag (no PLC). */
  connection?: string;
  /** The PLC tag as the export names it: Motor_Run, "Plant_Data".Conveyor.Running, or an absolute address. */
  plcTag?: string;
  /** Absolute PLC address when the tag uses one (%MW10, DB1.DBW4). */
  address?: string;
  /**
   * Resolved live/xref key of the PLC operand (tag:Motor_Run, db:Plant_Data.Conveyor.Running), set by the parser
   * when the PLC side is in the same model. Absent = not resolvable (internal tag, other PLC, unknown symbol).
   */
  plcKey?: string;
  comment?: string;
}

export type HmiItemKind =
  | 'io-field' // value display / input
  | 'date-time' // date/time field: the panel's clock (or a date/time tag)
  | 'symbolic-io' // value -> text list
  | 'text' // static text
  | 'button'
  | 'switch'
  | 'bar'
  | 'gauge'
  | 'graphic-view' // picture
  | 'graphic-io' // value -> graphic list
  | 'rectangle'
  | 'circle'
  | 'ellipse'
  | 'line'
  | 'polyline'
  | 'alarm-view'
  | 'trend-view'
  | 'faceplate'
  | 'other';

/** What an item does with a tag. */
export type HmiTagRole = 'value' | 'visibility' | 'appearance' | 'event';

export interface HmiItemTagRef {
  /** HMI tag name. */
  tag: string;
  role: HmiTagRole;
  /** For events: "Click", "Press", "Release", "Activate", ... */
  event?: string;
  /** For events: the system function, e.g. "SetBit", "ResetBit", "SetValue", "ActivateScreen". */
  action?: string;
}

export interface HmiItem {
  /** Unique within the screen (object name, or generated). */
  id: string;
  kind: HmiItemKind;
  /** Original export type, e.g. "Hmi.Screen.IOField". */
  type: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Static text (texts, button labels) in the export's first language. */
  text?: string;
  /** IO field output format, e.g. "s999.9". */
  format?: string;
  /** IO field mode as configured on the panel. In Technician everything is display-only. */
  mode?: 'output' | 'input' | 'input-output';
  /** Unit text shown after the value, when configured. */
  unit?: string;
  foreColor?: string; // "#rrggbb"
  backColor?: string;
  fontSize?: number;
  /** Process value and other tag uses (visibility, appearance animations, events). */
  tags: HmiItemTagRef[];
  /** Screen opened by a button event (ActivateScreen), for navigation inside the viewer. */
  navigateTo?: string;
  /** Picture of a graphic view (name in HmiDevice.graphics), v0.8. */
  picture?: string;
  /** Graphic list of a graphic I/O field (name in HmiDevice.graphicLists): the picture follows the process value. */
  pictureList?: string;
  /** How the picture fills the item: 'stretch' (AutoSizing StretchPicture) or 'contain'. */
  pictureFit?: 'stretch' | 'contain';
  /** Layer number (drawn in ascending order). */
  layer?: number;
}

export interface HmiScreen {
  name: string;
  number?: number;
  /** Screen folder path inside the device. */
  folder?: string;
  width: number;
  height: number;
  backColor?: string;
  /** Template screen whose items are drawn underneath. */
  template?: string;
  items: HmiItem[];
}

// ---------------------------------------------------------------- diagnostics

export type DiagnosticSeverity = 'info' | 'warning' | 'error';

export interface ParseDiagnostic {
  severity: DiagnosticSeverity;
  /** Stable machine-readable code: "unsupported-file", "unknown-instruction", "bad-xml", ... */
  code: string;
  message: string;
  file?: string;
  line?: number;
  block?: string;
}

// ---------------------------------------------------------------- helpers

export function blockId(kind: BlockKind, number: number | undefined, name: string): string {
  return number !== undefined && Number.isFinite(number) ? `${kind}${number}` : `${kind}:${name}`;
}

export function emptyModel(tool: SourceTool): ProgramModel {
  return {
    modelVersion: PROGRAM_MODEL_VERSION,
    source: { tool, files: [] },
    plc: {},
    blocks: [],
    tags: [],
    hardware: [],
    alarms: [],
    diagnostics: [],
  };
}

/** Normalise a Siemens order number: "6ES7 315-2AH14-0AB0" -> "6ES7315-2AH14-0AB0". */
export function normalizeOrderNumber(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}
