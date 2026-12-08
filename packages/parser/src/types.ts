import type { BlockKind, ParseDiagnostic, ProgramModel, SourceFileKind } from '@technician/program-model';

/** One file from the customer's export (folder or zip, flattened). */
export interface InputFile {
  /** Path inside the export, forward slashes. */
  path: string;
  data: Uint8Array;
}

/** A file after detection and text decoding. */
export interface DecodedFile {
  path: string;
  kind: SourceFileKind;
  text: string;
}

/**
 * Shared state while parsing one export. Parsers append to ctx.model and
 * report problems through ctx.diag; they never throw for bad input.
 */
export interface ParseContext {
  model: ProgramModel;
  diag(d: ParseDiagnostic): void;
  /**
   * Block symbols (Classic symbol table rows whose address is a block, e.g.
   * "Motor_FB" -> FB 10). Filled by the symbol-table parser, read by the
   * source parsers so `FUNCTION_BLOCK "Motor_FB"` gets number 10.
   * Keys are symbol names exactly as in the table (case-sensitive).
   */
  blockSymbols: Map<string, { kind: BlockKind; number: number }>;
}
