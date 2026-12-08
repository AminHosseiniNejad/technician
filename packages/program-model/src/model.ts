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
