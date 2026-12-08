/**
 * TIA Portal PLC tag table export (Openness):
 * Document > SW.Tags.PlcTagTable > ObjectList > SW.Tags.PlcTag
 *   AttributeList { Name, DataTypeName, LogicalAddress } + ObjectList > MultilingualText "Comment".
 * User constants (SW.Tags.PlcUserConstant) are counted and skipped.
 */
import { normalizeAddress, type Tag } from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';
import { descendants, kid, kidText, kids, multilingualText, parseXmlDocument, setToolVersion, type XNode } from './simaticml.js';

export function parseTagTable(ctx: ParseContext, file: DecodedFile): void {
  const root = parseXmlDocument(ctx, file);
  if (!root) return;
  const doc = kid(root, 'Document') ?? root;
  setToolVersion(ctx, doc);

  let constants = 0;
  for (const table of descendants(doc, 'SW.Tags.PlcTagTable')) {
    const tableName = kidText(kid(table, 'AttributeList'), 'Name');
    const list = kid(table, 'ObjectList');
    for (const el of kids(list, 'SW.Tags.PlcTag')) {
      const tag = readTag(ctx, file, el, tableName);
      if (tag) ctx.model.tags.push(tag);
    }
    constants += kids(list, 'SW.Tags.PlcUserConstant').length;
  }
  if (constants > 0) {
    ctx.diag({ severity: 'info', code: 'user-constants-skipped', message: `${constants} user constant(s) not imported`, file: file.path });
  }
}

function readTag(ctx: ParseContext, file: DecodedFile, el: XNode, table: string | undefined): Tag | undefined {
  const a = kid(el, 'AttributeList');
  const name = kidText(a, 'Name');
  if (!name) return undefined;
  const tag: Tag = { name, datatype: kidText(a, 'DataTypeName') ?? '' };
  const logical = kidText(a, 'LogicalAddress');
  if (logical) {
    const address = normalizeAddress(logical);
    if (address) tag.address = address;
    else ctx.diag({ severity: 'warning', code: 'bad-address', message: `Tag ${name}: address "${logical}" not understood`, file: file.path });
  }
  const comment = multilingualText(kid(el, 'ObjectList'), 'Comment');
  if (comment) tag.comment = comment;
  if (table) tag.table = table;
  return tag;
}
