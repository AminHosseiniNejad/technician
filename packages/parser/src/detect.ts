import type { SourceFileKind } from '@technician/program-model';

/**
 * Decide what an export file is, from its extension and first bytes of text.
 * Content wins over extension for XML (TIA writes .xml for blocks, types and tag tables).
 */
export function detectKind(path: string, text: string): SourceFileKind {
  const lower = path.toLowerCase();
  const head = text.slice(0, 4000);

  if (lower.endsWith('.aml') || /<CAEXFile\b/.test(head)) return 'aml-hardware';
  if (lower.endsWith('.xml')) {
    if (/<SW\.Tags\.PlcTagTable\b/.test(head)) return 'tia-tag-table';
    if (/<SW\.Types\.PlcStruct\b/.test(head)) return 'simaticml-type';
    if (/<SW\.Blocks\.(OB|FB|FC|GlobalDB|InstanceDB|ArrayDB)\b/.test(head)) return 'simaticml-block';
    if (/<Document\b/.test(head) && /SW\.Blocks/.test(text)) return 'simaticml-block';
    return 'unknown';
  }
  if (lower.endsWith('.awl') || lower.endsWith('.stl')) return 'classic-stl-source';
  if (lower.endsWith('.scl') || lower.endsWith('.inp')) return 'classic-scl-source';
  if (lower.endsWith('.sdf') || lower.endsWith('.seq') || lower.endsWith('.asc')) return 'classic-symbols';
  if (lower.endsWith('.cfg')) return 'classic-hardware';
  if (lower.endsWith('.txt') || lower.endsWith('.csv')) {
    if (/ALARM_S|ALARM_8P|Message text|Meldetext/i.test(head)) return 'classic-message-texts';
    return 'unknown';
  }
  return 'unknown';
}
