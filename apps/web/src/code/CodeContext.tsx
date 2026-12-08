import { createContext, useContext } from 'react';

export type XrefRequest = { raw: string; blockId: string } | { key: string; label?: string };

export interface CodeCtx {
  machineId: string;
  versionId: string;
  openOperand: (raw: string, blockId: string) => void;
  openKey: (key: string, label?: string) => void;
  /** Path of a block (with optional target network / line / part) in this version. */
  blockHref: (blockId: string, target?: { network?: number; line?: number; part?: string }) => string;
}

export const CodeContext = createContext<CodeCtx | null>(null);

export function useCode(): CodeCtx {
  const c = useContext(CodeContext);
  if (!c) throw new Error('CodeContext missing');
  return c;
}

export function targetHash(t?: { network?: number; line?: number; part?: string }): string {
  if (!t?.network) return '';
  return `#n${t.network}${t.line ? `-l${t.line}` : t.part ? `-p${encodeURIComponent(t.part)}` : ''}`;
}

export function parseTargetHash(hash: string): { network: number; line?: number; part?: string } | null {
  const m = /^#n(\d+)(?:-l(\d+)|-p(.+))?$/.exec(hash);
  if (!m) return null;
  return { network: Number(m[1]), line: m[2] ? Number(m[2]) : undefined, part: m[3] ? decodeURIComponent(m[3]) : undefined };
}
