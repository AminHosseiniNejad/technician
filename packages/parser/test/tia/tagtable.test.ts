import { describe, expect, it } from 'vitest';
import { parseTagTable } from '../../src/tia/tagtable.js';
import { fixtureFile, inlineFile, newCtx } from './helpers.js';

describe('parseTagTable', () => {
  it('reads PLC tags with normalised addresses, comments and table name', () => {
    const ctx = newCtx();
    const file = fixtureFile('PLC_1/PLC tags/Machine IO.xml');
    expect(file.kind).toBe('tia-tag-table');
    parseTagTable(ctx, file);
    expect(ctx.model.tags).toHaveLength(14);
    expect(ctx.model.tags[0]).toEqual({ name: 'Start_PB', address: '%I0.0', datatype: 'Bool', comment: 'Start push button', table: 'Machine IO' });
    expect(ctx.model.tags.find((t) => t.name === 'Drive_Speed')).toMatchObject({ address: '%QW64', datatype: 'Int' });
    expect(ctx.model.source.toolVersion).toBe('TIA Portal V18');
    expect(ctx.model.diagnostics).toEqual([expect.objectContaining({ severity: 'info', code: 'user-constants-skipped' })]);
  });

  it('keeps tags without address and warns on unknown addresses', () => {
    const ctx = newCtx();
    parseTagTable(
      ctx,
      inlineFile(
        'Tags.xml',
        `<Document><SW.Tags.PlcTagTable ID="0"><AttributeList><Name>T</Name></AttributeList><ObjectList>
          <SW.Tags.PlcTag ID="1"><AttributeList><DataTypeName>Bool</DataTypeName><LogicalAddress>%IW256:P</LogicalAddress><Name>A</Name></AttributeList></SW.Tags.PlcTag>
          <SW.Tags.PlcTag ID="2"><AttributeList><DataTypeName>Bool</DataTypeName><LogicalAddress>%X99</LogicalAddress><Name>B</Name></AttributeList></SW.Tags.PlcTag>
          <SW.Tags.PlcTag ID="3"><AttributeList><DataTypeName>Int</DataTypeName><Name>C</Name></AttributeList></SW.Tags.PlcTag>
        </ObjectList></SW.Tags.PlcTagTable></Document>`,
      ),
    );
    expect(ctx.model.tags).toEqual([
      { name: 'A', address: '%PIW256', datatype: 'Bool', table: 'T' },
      { name: 'B', datatype: 'Bool', table: 'T' },
      { name: 'C', datatype: 'Int', table: 'T' },
    ]);
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'warning', code: 'bad-address' });
  });

  it('reports malformed XML', () => {
    const ctx = newCtx();
    parseTagTable(ctx, inlineFile('Tags.xml', '<Document><SW.Tags.PlcTagTable>'));
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'error', code: 'bad-xml' });
  });
});
