import { describe, expect, it } from 'vitest';
import type { Access, GraphBody, TextBody } from '@technician/program-model';
import { parseSimaticMl } from '../../src/tia/simaticml.js';
import { blockXml, fixtureFile, inlineFile, newCtx } from './helpers.js';

const brief = (a: Access) => `${a.operand.raw}:${a.kind}${a.part ? `@${a.part}` : ''}`;

function parseFixture(rel: string) {
  const ctx = newCtx();
  parseSimaticMl(ctx, fixtureFile(rel));
  return ctx;
}

function parseInline(xml: string) {
  const ctx = newCtx();
  parseSimaticMl(ctx, inlineFile('Block.xml', xml));
  return ctx;
}

describe('parseSimaticMl: LAD FB', () => {
  const ctx = parseFixture('PLC_1/Program blocks/Motor_FB.xml');
  const fb = ctx.model.blocks[0]!;

  it('reads block attributes and tool version', () => {
    expect(ctx.model.source.toolVersion).toBe('TIA Portal V18');
    expect(fb).toMatchObject({
      id: 'FB10',
      kind: 'FB',
      number: 10,
      name: 'Motor_FB',
      language: 'LAD',
      title: 'Motor control',
      comment: 'Direct-on-line motor with feedback monitoring',
      author: 'ENG',
      family: 'Motors',
      version: '1.2',
      protected: false,
      safety: false,
    });
    expect(ctx.model.diagnostics).toEqual([]);
  });

  it('reads the interface with comments, start values, structs and multi-instances', () => {
    const sections = fb.interface.map((s) => s.section);
    expect(sections).toEqual(['Input', 'Output', 'InOut', 'Static', 'Temp', 'Constant']);
    const input = fb.interface[0]!.members;
    expect(input[0]).toEqual({ name: 'Start', datatype: 'Bool', initial: 'false', comment: 'Start command' });
    const stat = fb.interface[3]!.members;
    const timer = stat.find((m) => m.name === 'Run_Timer')!;
    expect(timer.datatype).toBe('TON_TIME');
    expect(timer.members?.map((m) => m.name)).toEqual(['IN', 'PT', 'Q', 'ET']);
    const settings = stat.find((m) => m.name === 'Settings')!;
    expect(settings.members).toEqual([
      { name: 'Max_Speed', datatype: 'Int', initial: '1500' },
      { name: 'Ramp', datatype: 'Time', initial: 'T#2S' },
    ]);
  });

  it('builds network 1 graph: series contacts, parallel branch, negated contacts, coil', () => {
    const nw = fb.networks[0]!;
    expect(nw.index).toBe(1);
    expect(nw.title).toBe('Run latch'); // en-US preferred over de-DE
    expect(nw.comment).toBe('Self-holding run latch');
    const body = nw.body as GraphBody;
    expect(body.kind).toBe('graph');
    expect(body.parts.map((p) => p.name)).toEqual(['Contact', 'Contact', 'O', 'Contact', 'Contact', 'Coil']);
    expect(body.parts[2]!.templateValues).toEqual({ Card: '2' });
    expect(body.parts[3]!.negated).toBe(true);
    expect(body.parts[0]!.negated).toBeUndefined();
    expect(body.wires).toHaveLength(11);
    expect(body.wires[0]).toEqual({
      uid: '32',
      from: { kind: 'powerrail' },
      to: [
        { kind: 'pin', part: '26', pin: 'in' },
        { kind: 'pin', part: '27', pin: 'in' },
      ],
    });
    expect(body.wires[1]!.from).toEqual({ kind: 'operand', operand: { raw: '#Start', kind: 'local', name: 'Start' } });
    expect(nw.accesses.map(brief)).toEqual([
      '#Start:read@26',
      '#Running:read@27',
      '#Stop:read@29',
      '#Fault:read@30',
      '#Running:write@31',
    ]);
  });

  it('classifies timer box output, set/reset coils and instance in network 2', () => {
    const nw = fb.networks[1]!;
    expect(nw.title).toBe('Feedback monitoring');
    expect(nw.comment).toBeUndefined(); // empty text
    const ton = (nw.body as GraphBody).parts.find((p) => p.name === 'TON')!;
    expect(ton.templateValues).toEqual({ time_type: 'Time' });
    expect(nw.accesses.map(brief)).toEqual([
      '#Running:read@28',
      '#Run_Time:write@29', // ET output pin
      '#Feedback:read@31',
      '#Fault:write@32', // SCoil
      '#Reset:read@33',
      '#Fault:write@34', // RCoil
      '#Run_Timer:readwrite@29', // instruction instance
    ]);
    // the literal T#5S is an operand endpoint but not an access
    const pt = (nw.body as GraphBody).wires.find((w) => w.uid === '43')!;
    expect(pt.from).toEqual({ kind: 'operand', operand: { raw: 'T#5S', kind: 'literal' } });
  });

  it('classifies MOVE output to a global tag and open ENO', () => {
    const nw = fb.networks[2]!;
    expect(nw.accesses.map(brief)).toEqual(['#Speed_SP:read@25', '"Drive_Speed":write@25', '#Running:read@24']);
    expect(nw.accesses[1]!.operand).toEqual({ raw: '"Drive_Speed"', kind: 'symbol', name: 'Drive_Speed' });
    const eno = (nw.body as GraphBody).wires.find((w) => w.uid === '31')!;
    expect(eno.to).toEqual([{ kind: 'openbranch' }]);
  });

  it('classifies edge memory as readwrite and DB member coil as write', () => {
    const nw = fb.networks[3]!;
    expect(nw.accesses.map(brief)).toEqual([
      '#Start_Count:read@28',
      '#Start_Count:write@28',
      '"Plant_Data".StartPulse:write@29',
      '#Start:read@27',
      '#Start_Mem:readwrite@27',
    ]);
    expect(nw.accesses[2]!.operand).toEqual({ raw: '"Plant_Data".StartPulse', kind: 'db-member', db: 'Plant_Data', name: 'StartPulse' });
  });
});

describe('parseSimaticMl: calls, FBD, safety', () => {
  it('records Call parts with instance and parameter directions', () => {
    const ctx = parseFixture('PLC_1/Program blocks/Main.xml');
    const ob = ctx.model.blocks[0]!;
    expect(ob).toMatchObject({ id: 'OB1', kind: 'OB', name: 'Main', title: '"Main Program Sweep (Cycle)"' });
    const nw = ob.networks[0]!;
    const call = (nw.body as GraphBody).parts[0]!;
    expect(call).toEqual({
      uid: '29',
      name: 'Call',
      call: { block: 'Motor_FB', blockKind: 'FB', instance: { raw: '"Motor_1_DB"', kind: 'block', name: 'Motor_1_DB' } },
    });
    expect(nw.accesses.map(brief)).toEqual([
      '"Start_PB":read@29',
      '"Stop_PB":read@29',
      '"Motor_Fbk":read@29',
      '"Ack_PB":read@29',
      '"Motor_Run":write@29',
      '"Motor_Fault":write@29',
      '"Plant_Data".StartCount:readwrite@29',
      '"Motor_FB":call@29',
      '"Motor_1_DB":readwrite@29',
    ]);
    const fcs = ob.networks[2]!.accesses.filter((a) => a.kind === 'call').map((a) => a.operand.name);
    expect(fcs).toEqual(['Scale_FC', 'Alarm_FC']);
  });

  it('reads FBD with negated input pin', () => {
    const ctx = parseFixture('PLC_1/Program blocks/Alarm_FC.xml');
    const fc = ctx.model.blocks[0]!;
    expect(fc.language).toBe('FBD');
    const nw = fc.networks[0]!;
    expect(nw.language).toBe('FBD');
    expect((nw.body as GraphBody).parts[0]).toEqual({ uid: '24', name: 'A', negatedPins: ['in2'], templateValues: { Card: '2' } });
    expect(nw.accesses.map(brief)).toEqual(['"Motor_Fault":read@24', '"Ack_PB":read@24', '"Alarm_Lamp":write@25']);
  });

  it('flags F-blocks as safety and strips the F_ prefix', () => {
    const ctx = parseFixture('PLC_1/Program blocks/Main_Safety.xml');
    const fb = ctx.model.blocks[0]!;
    expect(fb).toMatchObject({ id: 'FB1', safety: true, language: 'LAD' });
    expect(fb.networks[0]!.language).toBe('LAD');
    expect(fb.networks[0]!.accesses.map(brief)).toEqual(['"EStop_OK":read@23', '"Safe_Enable":write@24']);
  });
});

describe('parseSimaticMl: SCL and STL text', () => {
  it('rebuilds SCL from tokens', () => {
    const ctx = parseFixture('PLC_1/Program blocks/Pump_Ctrl.xml');
    const fb = ctx.model.blocks[0]!;
    expect(fb.language).toBe('SCL');
    const nw = fb.networks[0]!;
    expect(nw.title).toBeUndefined();
    expect((nw.body as TextBody).text).toBe(
      [
        '// Pump runs only with enough level',
        'IF #Enable AND NOT "Level_Low" THEN',
        '    #Run := TRUE;',
        'ELSE',
        '    #Run := FALSE;',
        'END_IF;',
        '"Scale_FC"(In := #Raw,',
        '           Out => #Scaled);',
        '"Plant_Data".Pump_Speed := #Speed_SP * 2.0; (* doubled for the gear ratio *)',
      ].join('\n'),
    );
  });

  it('rebuilds STL one statement per line', () => {
    const ctx = parseFixture('PLC_1/Program blocks/Scale_FC.xml');
    const fc = ctx.model.blocks[0]!;
    expect(fc).toMatchObject({ id: 'FC30', language: 'STL' });
    expect(fc.interface.find((s) => s.section === 'Return')!.members[0]!.datatype).toBe('Void');
    expect((fc.networks[0]!.body as TextBody).text).toBe(
      ['L #In', 'L 10', '*I', 'T #Out', '// flag when level is low', 'A "Level_Low"', '= %M10.1  // low level flag'].join('\n'),
    );
  });
});

describe('parseSimaticMl: DBs and UDTs', () => {
  it('reads a global DB', () => {
    const db = parseFixture('PLC_1/Program blocks/Plant_Data.xml').model.blocks[0]!;
    expect(db).toMatchObject({ id: 'DB1', kind: 'DB', language: 'DB', networks: [], comment: 'Shared plant data' });
    const members = db.interface[0]!.members;
    expect(db.interface[0]!.section).toBe('Static');
    expect(members[0]).toEqual({ name: 'StartCount', datatype: 'Int', initial: '0', comment: 'Number of conveyor starts' });
    expect(members.find((m) => m.name === 'Conveyor')).toMatchObject({ datatype: '"MotorData"' });
    expect(members.find((m) => m.name === 'Conveyor')!.members).toHaveLength(3);
  });

  it('reads an instance DB', () => {
    const db = parseFixture('PLC_1/Program blocks/Motor_1_DB.xml').model.blocks[0]!;
    expect(db).toMatchObject({ id: 'DB10', instanceOf: 'Motor_FB', title: 'Conveyor motor instance' });
    expect(db.interface.map((s) => s.section)).toEqual(['Input', 'Output', 'InOut', 'Static']);
  });

  it('reads a PLC data type as UDT without number', () => {
    const ctx = parseFixture('PLC_1/PLC data types/MotorData.xml');
    const udt = ctx.model.blocks[0]!;
    expect(udt).toMatchObject({ id: 'UDT:MotorData', kind: 'UDT', language: 'UDT', comment: 'Motor status record' });
    expect(udt.number).toBeUndefined();
    expect(udt.title).toBeUndefined();
    expect(udt.interface[0]).toEqual({
      section: 'None',
      members: [
        { name: 'Running', datatype: 'Bool' },
        { name: 'Speed', datatype: 'Int', comment: 'Actual speed in rpm' },
        { name: 'Hours', datatype: 'DInt', initial: '0', comment: 'Operating hours' },
      ],
    });
  });
});

describe('parseSimaticMl: older formats and edge cases', () => {
  it('reports malformed XML without throwing', () => {
    const ctx = parseInline('<Document><SW.Blocks.FC><AttributeList></Document>');
    expect(ctx.model.blocks).toEqual([]);
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'error', code: 'bad-xml', file: 'Block.xml' });
  });

  it('warns when there is no block', () => {
    const ctx = parseInline(blockXml('<Other />'));
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'warning', code: 'no-block' });
  });

  it('handles V14-style FlgNet v1 with absolute addresses, array indices and multi-instance calls', () => {
    const xml = blockXml(`
  <SW.Blocks.FC ID="0">
    <AttributeList>
      <Interface><Sections xmlns="http://www.siemens.com/automation/Openness/SW/Interface/v2">
        <Section Name="Temp"><Member Name="i" Datatype="Int" /></Section>
      </Sections></Interface>
      <Name>Old_FC</Name>
      <Number>7</Number>
      <ProgrammingLanguage>LAD</ProgrammingLanguage>
    </AttributeList>
    <ObjectList>
      <SW.Blocks.CompileUnit ID="1" CompositionName="CompileUnits">
        <AttributeList>
          <NetworkSource><FlgNet xmlns="http://www.siemens.com/automation/Openness/SW/NetworkSource/FlgNet/v1">
            <Parts>
              <Access Scope="Address" UId="21"><Address Area="Input" Type="Bool" BitOffset="11" /></Access>
              <Access Scope="Address" UId="22"><Address Area="DB" Type="Word" BlockNumber="5" BitOffset="16" /></Access>
              <Access Scope="GlobalVariable" UId="23">
                <Symbol>
                  <Component Name="Recipe_DB" />
                  <Component Name="Values" AccessModifier="Array">
                    <Access Scope="LocalVariable"><Symbol><Component Name="i" /></Symbol></Access>
                  </Component>
                </Symbol>
              </Access>
              <Access Scope="Address" UId="24"><Address Area="PeripheryInput" Type="Word" BitOffset="2048" /></Access>
              <Access Scope="GlobalConstant" UId="25"><Constant Name="MAX_SPEED" /></Access>
              <Part Name="Contact" UId="30" />
              <Part Name="Move" UId="31"><TemplateValue Name="Card" Type="Cardinality">1</TemplateValue></Part>
              <Call UId="32">
                <CallInfo Name="Valve_FB" BlockType="FB">
                  <Instance Scope="LocalVariable" UId="33"><Component Name="Valve1" /></Instance>
                  <Parameter Name="Cmd" Section="InOut" Type="Int" />
                </CallInfo>
              </Call>
            </Parts>
            <Wires>
              <Wire UId="40"><Powerrail /><NameCon UId="30" Name="in" /></Wire>
              <Wire UId="41"><IdentCon UId="21" /><NameCon UId="30" Name="operand" /></Wire>
              <Wire UId="42"><NameCon UId="30" Name="out" /><NameCon UId="31" Name="en" /></Wire>
              <Wire UId="43"><IdentCon UId="24" /><NameCon UId="31" Name="in" /></Wire>
              <Wire UId="44"><NameCon UId="31" Name="out1" /><IdentCon UId="22" /></Wire>
              <Wire UId="45"><NameCon UId="31" Name="eno" /><NameCon UId="32" Name="en" /></Wire>
              <Wire UId="46"><IdentCon UId="23" /><NameCon UId="32" Name="Cmd" /></Wire>
            </Wires>
          </FlgNet></NetworkSource>
          <ProgrammingLanguage>LAD</ProgrammingLanguage>
        </AttributeList>
      </SW.Blocks.CompileUnit>
      <SW.Blocks.CompileUnit ID="2" CompositionName="CompileUnits">
        <AttributeList>
          <NetworkSource />
          <ProgrammingLanguage>LAD</ProgrammingLanguage>
        </AttributeList>
      </SW.Blocks.CompileUnit>
    </ObjectList>
  </SW.Blocks.FC>`, 'V14 SP1');
    const ctx = parseInline(xml);
    expect(ctx.model.source.toolVersion).toBe('TIA Portal V14 SP1');
    const fc = ctx.model.blocks[0]!;
    const nw = fc.networks[0]!;
    expect(nw.accesses.map(brief)).toEqual([
      '%I1.3:read@30',
      '%DB5.DBW2:write@31',
      '"Recipe_DB".Values[#i]:readwrite@32',
      '#i:read@32',
      '%IW256:P:read@31',
      '"MAX_SPEED":read',
      '"Valve_FB":call@32',
      '#Valve1:readwrite@32',
    ]);
    expect(nw.accesses[0]!.operand).toEqual({ raw: '%I1.3', kind: 'address', address: '%I1.3' });
    expect(nw.accesses[4]!.operand.address).toBe('%PIW256');
    expect(nw.accesses[2]).toMatchObject({
      operand: { kind: 'db-member', db: 'Recipe_DB', name: 'Values[#i]' },
      unresolved: true,
      note: 'variable array index',
    });
    // the global constant is unwired here, still listed as a read
    expect(nw.accesses[5]!.part).toBeUndefined();
    expect((nw.body as GraphBody).parts[2]!.call!.instance).toEqual({ raw: '#Valve1', kind: 'local', name: 'Valve1' });
    expect(fc.networks[1]).toMatchObject({ index: 2, body: { kind: 'graph', parts: [], wires: [] }, accesses: [] });
  });

  it('lists unwired operands as reads', () => {
    const xml = blockXml(`
  <SW.Blocks.FC ID="0"><AttributeList><Name>X</Name><Number>1</Number><ProgrammingLanguage>FBD</ProgrammingLanguage></AttributeList>
    <ObjectList><SW.Blocks.CompileUnit ID="1"><AttributeList><NetworkSource><FlgNet>
      <Parts><Access Scope="GlobalConstant" UId="21"><Constant Name="MAX_SPEED" /></Access></Parts><Wires />
    </FlgNet></NetworkSource></AttributeList></SW.Blocks.CompileUnit></ObjectList>
  </SW.Blocks.FC>`);
    const nw = parseInline(xml).model.blocks[0]!.networks[0]!;
    expect(nw.language).toBe('FBD');
    expect(nw.accesses).toEqual([{ operand: { raw: '"MAX_SPEED"', kind: 'symbol', name: 'MAX_SPEED' }, kind: 'read' }]);
  });

  it('shows know-how protected blocks with interface only', () => {
    const xml = blockXml(`
  <SW.Blocks.FB ID="0"><AttributeList>
    <Interface><Sections><Section Name="Input"><Member Name="In1" Datatype="Bool" /></Section></Sections></Interface>
    <IsKnowHowProtected>true</IsKnowHowProtected><Name>Secret_FB</Name><Number>99</Number><ProgrammingLanguage>SCL</ProgrammingLanguage>
  </AttributeList>
  <ObjectList><SW.Blocks.CompileUnit ID="1"><AttributeList><NetworkSource /></AttributeList></SW.Blocks.CompileUnit></ObjectList>
  </SW.Blocks.FB>`);
    const ctx = parseInline(xml);
    const fb = ctx.model.blocks[0]!;
    expect(fb).toMatchObject({ id: 'FB99', protected: true, networks: [] });
    expect(fb.interface[0]!.members[0]!.name).toBe('In1');
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'info', code: 'know-how-protected', block: 'FB99' });
  });

  it('summarises GRAPH sequences', () => {
    const xml = blockXml(`
  <SW.Blocks.FB ID="0"><AttributeList><Name>Seq_FB</Name><Number>50</Number><ProgrammingLanguage>GRAPH</ProgrammingLanguage></AttributeList>
  <ObjectList><SW.Blocks.CompileUnit ID="1"><AttributeList>
    <NetworkSource><Graph xmlns="http://www.siemens.com/automation/Openness/SW/NetworkSource/Graph/v4">
      <Sequence><Steps>
        <Step Number="1" Init="true" Name="Init" /><Step Number="2" Name="Fill" /><Step Number="3" Name="Drain" />
      </Steps><Transitions>
        <Transition Number="1" Name="T1" /><Transition Number="2" Name="T2" />
      </Transitions></Sequence>
    </Graph></NetworkSource>
    <ProgrammingLanguage>GRAPH</ProgrammingLanguage>
  </AttributeList></SW.Blocks.CompileUnit></ObjectList>
  </SW.Blocks.FB>`);
    const ctx = parseInline(xml);
    const nw = ctx.model.blocks[0]!.networks[0]!;
    expect(nw.language).toBe('GRAPH');
    expect(nw.body).toEqual({ kind: 'text', text: 'GRAPH sequence: 3 steps, 2 transitions\nSteps: Init, Fill, Drain' });
    expect(ctx.model.diagnostics[0]).toMatchObject({ severity: 'info', code: 'graph-placeholder', block: 'FB50' });
  });

  it('rebuilds an STL call and labels', () => {
    const xml = blockXml(`
  <SW.Blocks.FC ID="0"><AttributeList><Name>S</Name><Number>2</Number><ProgrammingLanguage>STL</ProgrammingLanguage></AttributeList>
  <ObjectList><SW.Blocks.CompileUnit ID="1"><AttributeList><NetworkSource><StatementList xmlns="http://www.siemens.com/automation/Openness/SW/NetworkSource/StatementList/v2">
    <StlStatement><LabelDeclaration><Label Name="M001" /></LabelDeclaration><StlToken Text="A_BRACK" /></StlStatement>
    <StlStatement><StlToken Text="JC" /><Label Name="M002" /></StlStatement>
    <StlStatement><StlToken Text="CALL" /><Access Scope="Call"><CallInfo Name="Motor_FB" BlockType="FB">
      <Instance Scope="GlobalVariable"><Component Name="Motor_1_DB" /></Instance>
      <Parameter Name="Start" Section="Input"><Access Scope="Address"><Address Area="Memory" Type="Bool" BitOffset="0" /></Access></Parameter>
    </CallInfo></Access></StlStatement>
  </StatementList></NetworkSource></AttributeList></SW.Blocks.CompileUnit></ObjectList>
  </SW.Blocks.FC>`);
    const nw = parseInline(xml).model.blocks[0]!.networks[0]!;
    expect((nw.body as TextBody).text).toBe('M001: A(\nJC M002\nCALL "Motor_FB", "Motor_1_DB"\n   Start := %M0.0');
  });
});
