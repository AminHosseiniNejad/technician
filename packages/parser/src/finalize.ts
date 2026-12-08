import { normalizeOrderNumber, type ProgramModel } from '@technician/program-model';

/** Post-processing shared by Classic and TIA: sort, dedupe, fill PLC info from hardware. */
export function finalizeModel(model: ProgramModel): void {
  const kindOrder = ['OB', 'FB', 'FC', 'SFB', 'SFC', 'DB', 'UDT'];
  model.blocks.sort(
    (a, b) =>
      kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) ||
      (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name),
  );

  const seen = new Set<string>();
  model.blocks = model.blocks.filter((b) => {
    if (seen.has(b.id)) {
      model.diagnostics.push({ severity: 'warning', code: 'duplicate-block', message: `Block ${b.id} appears twice; first kept`, block: b.id });
      return false;
    }
    seen.add(b.id);
    return true;
  });

  for (const h of model.hardware) if (h.orderNumber) h.orderNumber = normalizeOrderNumber(h.orderNumber);
  if (!model.plc.cpuOrderNumber) {
    const cpu = model.hardware.find((h) => h.type === 'cpu');
    if (cpu) {
      model.plc.cpuOrderNumber = cpu.orderNumber;
      model.plc.firmware ??= cpu.firmware;
      model.plc.name ??= cpu.station ?? cpu.name;
    }
  }
}
