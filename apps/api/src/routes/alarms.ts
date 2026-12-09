import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type {
  AlarmCategory,
  AlarmDataset,
  AlarmFile,
  AlarmFileKind,
  AlarmOccurrence,
  BacktestResult,
  EntryInput,
  EntryLink,
  MachineState,
  StateConfig,
  StateSuggestion,
  StopCard,
} from '@technician/api-contract';
import { NOMINAL } from '@technician/api-contract';
import { backtest, suggestStates, type SuggestTag } from '@technician/alarms';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { saveEntry } from '../logbook.js';
import { getMachine, isUuid } from '../repo.js';
import {
  applyStopLabel,
  CATEGORIES,
  FILE_KINDS,
  getDataset,
  listDatasets,
  loadRecords,
  programContext,
  runAnalysis,
  saveOccurrenceLabel,
  saveStopLabel,
  setOccLabel,
  storeAlarmFile,
  type LoadedResult,
} from '../alarmStore.js';
import type { AppDeps } from '../app.js';

type DS = { Params: { id: string } };

const STATES: MachineState[] = ['production', 'setup', 'maintenance', 'stopped', 'manual', 'unknown'];
/** Alarm logs can be tens of MB (a year of a busy HMI): at least this much for this route, whatever MAX_UPLOAD_MB says. */
const MIN_ALARM_UPLOAD_MB = 100;

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const str = (v: unknown, what: string, max = 200): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > max) throw badRequest(`${what}: text, max ${max} characters`);
  return v.trim() || undefined;
};
const strList = (v: unknown, what: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 500 || v.some((x) => typeof x !== 'string' || !x || x.length > 300)) throw badRequest(`${what}: list of texts`);
  return [...new Set(v as string[])];
};

/** Validate a StateConfig body (confirmedBy/At are set by the server). */
function parseStates(b: unknown): StateConfig {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('body: StateConfig expected');
  const x = b as Record<string, unknown>;
  const out: StateConfig = {};
  const runTag = str(x.runTag, 'runTag');
  if (runTag) out.runTag = runTag;
  const modeTag = str(x.modeTag, 'modeTag');
  if (modeTag) out.modeTag = modeTag;
  if (x.modeMap !== undefined && x.modeMap !== null) {
    if (typeof x.modeMap !== 'object' || Array.isArray(x.modeMap)) throw badRequest('modeMap: { value: state }');
    const m: Record<string, MachineState> = {};
    for (const [k, v] of Object.entries(x.modeMap as Record<string, unknown>)) {
      if (!STATES.includes(v as MachineState)) throw badRequest(`modeMap: state must be one of ${STATES.join(', ')}`);
      m[k] = v as MachineState;
    }
    out.modeMap = m;
  }
  if (x.minStopSeconds !== undefined && x.minStopSeconds !== null) {
    const n = x.minStopSeconds;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 86400) throw badRequest('minStopSeconds: 0..86400');
    out.minStopSeconds = n;
  }
  const exp = strList(x.expectedOutsideProduction, 'expectedOutsideProduction');
  if (exp) out.expectedOutsideProduction = exp;
  const ops = strList(x.operatorKeys, 'operatorKeys');
  if (ops) out.operatorKeys = ops;
  return out;
}

/** One file from a multipart request with a limit raised for alarm logs (this route only). */
async function readAlarmUpload(req: FastifyRequest, maxMb: number): Promise<{ fileName: string; data: Buffer; kind: string }> {
  if (!req.isMultipart()) throw badRequest('multipart/form-data expected');
  let file: { fileName: string; data: Buffer } | undefined;
  let kind = '';
  for await (const part of req.parts({ limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 10 } })) {
    if (part.type === 'file') {
      const data = await part.toBuffer();
      if (part.file.truncated) throw new HttpError(413, 'too-large', `${part.filename} is larger than ${maxMb} MB`);
      file = { fileName: part.filename.replace(/^.*[\\/]/, ''), data };
    } else if (part.fieldname === 'kind') {
      kind = String(part.value ?? '');
    }
  }
  if (!file) throw badRequest('file is required');
  return { ...file, kind };
}

const ms = (s: string) => Date.parse(s);

export const alarmRoutes =
  ({ db, files, versions, alarmResults, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    async function analysed(id: string): Promise<{ ds: AlarmDataset; lr: LoadedResult }> {
      const ds = await getDataset(db, id);
      const lr = await alarmResults.get(ds.id);
      if (!lr) throw new HttpError(409, 'not-analysed', 'Run the analysis first');
      return { ds, lr };
    }

    // ------------------------------------------------------------ datasets

    app.get<{ Params: { machineId: string } }>('/api/machines/:machineId/alarm-datasets', async (req) => {
      await getMachine(db, req.params.machineId);
      return listDatasets(db, req.params.machineId);
    });

    app.post<{ Params: { machineId: string }; Body: { name?: string; versionId?: string; timezone?: string } }>(
      '/api/machines/:machineId/alarm-datasets',
      async (req, reply) => {
        const user = requireAdmin(req);
        const machine = await getMachine(db, req.params.machineId);
        const b = req.body ?? {};
        const name = typeof b.name === 'string' ? b.name.trim() : '';
        if (!name || name.length > 200) throw badRequest('name is required (max 200 characters)');
        if (typeof b.versionId !== 'string' || !isUuid(b.versionId)) throw badRequest('versionId is required');
        const v = await db.query('SELECT 1 FROM program_versions WHERE id = $1 AND machine_id = $2', [b.versionId, machine.id]);
        if (!v.rows.length) throw badRequest('versionId is not a version of this machine');
        const timezone = (typeof b.timezone === 'string' && b.timezone.trim()) || 'Europe/Stockholm';
        if (!validTimezone(timezone)) throw badRequest('timezone must be an IANA zone, e.g. Europe/Stockholm');
        const id = randomUUID();
        await db.transaction(async (tx) => {
          await tx.query(
            'INSERT INTO alarm_datasets (id, machine_id, version_id, name, timezone, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [id, machine.id, b.versionId, name, timezone, user.id, user.displayName],
          );
          await audit(tx, user, 'alarm-dataset.create', 'alarm-dataset', id, `Created alarm dataset "${name}"`, { machineId: machine.id, versionId: b.versionId, timezone });
        });
        return reply.status(201).send(await getDataset(db, id));
      },
    );

    app.get<DS>('/api/alarm-datasets/:id', async (req) => getDataset(db, req.params.id));

    // ------------------------------------------------------------ files

    app.post<DS>('/api/alarm-datasets/:id/files', async (req, reply): Promise<AlarmFile> => {
      const user = requireAdmin(req);
      const ds = await getDataset(db, req.params.id);
      const up = await readAlarmUpload(req, Math.max(config.maxUploadMb, MIN_ALARM_UPLOAD_MB));
      const kind = up.kind as AlarmFileKind;
      if (!FILE_KINDS.includes(kind)) throw badRequest(`kind must be one of ${FILE_KINDS.join(', ')}`);
      const id = await storeAlarmFile(db, files, ds, kind, up.fileName, up.data, user);
      const out = (await getDataset(db, ds.id)).files.find((x) => x.id === id)!;
      return reply.status(201).send(out);
    });

    app.delete<{ Params: { id: string; fileId: string } }>('/api/alarm-datasets/:id/files/:fileId', async (req, reply) => {
      const user = requireAdmin(req);
      const ds = await getDataset(db, req.params.id);
      const f = ds.files.find((x) => x.id === req.params.fileId);
      if (!f) throw notFound('File');
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM alarm_files WHERE id = $1 AND dataset_id = $2', [f.id, ds.id]);
        await audit(tx, user, 'alarm-dataset.file-delete', 'alarm-dataset', ds.id, `Removed ${f.kind} "${f.fileName}" from "${ds.name}"`, { fileId: f.id });
      });
      return reply.status(204).send();
    });

    // ------------------------------------------------------------ states

    app.get<DS>('/api/alarm-datasets/:id/state-suggestions', async (req): Promise<StateSuggestion[]> => {
      const ds = await getDataset(db, req.params.id);
      const { model } = await versions.get(ds.versionId);
      const tags: SuggestTag[] = [];
      const seen = new Set<string>();
      for (const t of model.tags) {
        if (seen.has(t.name.toLowerCase())) continue;
        seen.add(t.name.toLowerCase());
        tags.push({ key: `tag:${t.name}`, label: t.name, ...(t.comment ? { comment: t.comment } : {}) });
      }
      // Logged tags that are not in the program's tag table (HMI-internal tags, other PLCs) can be states too.
      const { tagLog } = await loadRecords(db, ds.id, ['tag-log']);
      for (const name of [...new Set(tagLog.map((s) => s.tag))].sort()) {
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        tags.push({ key: `tag:${name}`, label: name });
      }
      return suggestStates(tags);
    });

    app.put<DS & { Body: StateConfig }>('/api/alarm-datasets/:id/states', async (req) => {
      const user = requireAdmin(req);
      const ds = await getDataset(db, req.params.id);
      const states: StateConfig = { ...parseStates(req.body), confirmedBy: user.displayName, confirmedAt: new Date().toISOString() };
      await db.transaction(async (tx) => {
        await tx.query('UPDATE alarm_datasets SET states = $1::jsonb WHERE id = $2', [JSON.stringify(states), ds.id]);
        await audit(tx, user, 'alarm-dataset.states', 'alarm-dataset', ds.id, `Confirmed machine states of "${ds.name}"`, { states });
      });
      return getDataset(db, ds.id);
    });

    // ------------------------------------------------------------ analysis

    app.post<DS>('/api/alarm-datasets/:id/analyse', async (req) => {
      const user = requireAdmin(req);
      const ds = await getDataset(db, req.params.id);
      if (!ds.files.some((f) => f.kind === 'alarm-log')) throw new HttpError(409, 'conflict', 'Upload an alarm log first');
      await runAnalysis(db, versions, ds, async (tx, summary) => {
        await audit(tx, user, 'alarm-dataset.analyse', 'alarm-dataset', ds.id, `Analysed "${ds.name}": ${summary.occurrences} alarms, ${summary.stops} stops`, { summary });
      });
      alarmResults.forget(ds.id);
      return getDataset(db, ds.id);
    });

    app.get<DS & { Querystring: { from?: string; to?: string; category?: string; hideNominal?: string; alarmId?: string; limit?: string; offset?: string } }>(
      '/api/alarm-datasets/:id/occurrences',
      async (req) => {
        const { lr } = await analysed(req.params.id);
        const q = req.query;
        const from = q.from ? ms(q.from) : -Infinity;
        const to = q.to ? ms(q.to) : Infinity;
        if (Number.isNaN(from) || Number.isNaN(to)) throw badRequest('from/to must be ISO dates');
        let cats: Set<AlarmCategory> | undefined;
        if (q.category) {
          const list = q.category.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
          for (const c of list) if (!CATEGORIES.includes(c as AlarmCategory)) throw badRequest(`category must be among ${CATEGORIES.join(', ')}`);
          cats = new Set(list as AlarmCategory[]);
        }
        const hideNominal = q.hideNominal === '1' || q.hideNominal === 'true';
        const limit = Math.min(Math.max(Number(q.limit) || 500, 1), 5000);
        const offset = Math.max(Number(q.offset) || 0, 0);
        const rows = lr.result.occurrences.filter((o) => {
          const t = ms(o.raisedAt);
          if (t < from || t > to) return false;
          if (cats && !cats.has(o.category)) return false;
          if (hideNominal && NOMINAL.includes(o.category)) return false;
          if (q.alarmId && o.alarmId !== q.alarmId) return false;
          return true;
        });
        const states = lr.result.states
          .filter((s) => ms(s.end) >= from && ms(s.start) <= to)
          .map((s) => ({
            start: Number.isFinite(from) && ms(s.start) < from ? new Date(from).toISOString() : s.start,
            end: Number.isFinite(to) && ms(s.end) > to ? new Date(to).toISOString() : s.end,
            state: s.state,
          }));
        return { total: rows.length, items: rows.slice(offset, offset + limit), states };
      },
    );

    app.get<DS>('/api/alarm-datasets/:id/episodes', async (req) => (await analysed(req.params.id)).lr.result.episodes);

    app.get<DS>('/api/alarm-datasets/:id/stops', async (req): Promise<StopCard[]> => {
      const { lr } = await analysed(req.params.id);
      return [...lr.result.stops].sort((a, b) => ms(b.stop.start) - ms(a.stop.start) || b.stop.id.localeCompare(a.stop.id));
    });

    app.get<DS>('/api/alarm-datasets/:id/kpis', async (req) => (await analysed(req.params.id)).lr.result.kpis);

    app.get<DS>('/api/alarm-datasets/:id/backtest', async (req): Promise<BacktestResult> => backtest((await analysed(req.params.id)).lr.result.stops));

    // ------------------------------------------------------------ labels (technicians and admins)

    app.put<{ Params: { id: string; occId: string }; Body: { category?: AlarmCategory; cause?: string } }>(
      '/api/alarm-datasets/:id/occurrences/:occId/label',
      async (req): Promise<AlarmOccurrence> => {
        const user = requireUser(req);
        const { ds, lr } = await analysed(req.params.id);
        const occ = lr.occById.get(req.params.occId);
        if (!occ) throw notFound('Occurrence');
        const b = req.body ?? {};
        if (!CATEGORIES.includes(b.category as AlarmCategory)) throw badRequest(`category must be one of ${CATEGORIES.join(', ')}`);
        const cause = str(b.cause, 'cause', 500);
        const label = await db.transaction(async (tx) => {
          const l = await saveOccurrenceLabel(tx, ds.id, occ, { category: b.category!, cause }, user);
          await audit(tx, user, 'alarm.label', 'alarm-dataset', ds.id, `Labelled alarm ${occ.alarmId} at ${occ.raisedAt} as ${l.category}${cause ? `: ${cause}` : ''}`, {
            occurrenceId: occ.id,
            alarmId: occ.alarmId,
            raisedAt: occ.raisedAt,
            category: l.category,
            cause,
          });
          return l;
        });
        return setOccLabel(lr, occ.id, label)!;
      },
    );

    app.put<{ Params: { id: string; stopId: string }; Body: { cause?: string; toLogbook?: boolean } }>(
      '/api/alarm-datasets/:id/stops/:stopId/label',
      async (req): Promise<StopCard> => {
        const user = requireUser(req);
        const { ds, lr } = await analysed(req.params.id);
        const card = lr.stopById.get(req.params.stopId);
        if (!card) throw notFound('Stop');
        const b = req.body ?? {};
        const cause = str(b.cause, 'cause', 500);
        if (!cause) throw badRequest('cause is required');
        if (b.toLogbook !== undefined && typeof b.toLogbook !== 'boolean') throw badRequest('toLogbook must be true or false');

        let entry: { id: string; input: EntryInput } | undefined;
        if (b.toLogbook) entry = { id: card.label?.logbookEntryId ?? randomUUID(), input: await logbookEntryFor(ds, card, cause) };

        const label = await db.transaction(async (tx) => {
          if (entry) {
            const head = await tx.query<{ head_revision: number }>('SELECT head_revision FROM logbook_entries WHERE id = $1', [entry.id]);
            const input = head.rows[0] ? { ...entry.input, baseRevision: Number(head.rows[0].head_revision) } : entry.input;
            const r = await saveEntry(tx, user, entry.id, input);
            if (r.outcome !== 'unchanged') {
              await audit(tx, user, 'logbook.save', 'logbook-entry', entry.id, `${r.outcome === 'created' ? 'Created' : 'Updated'} logbook entry "${r.title}" (revision ${r.revision}) from a stop label`, {
                machineId: r.machineId,
                revision: r.revision,
                conflict: r.conflict,
                datasetId: ds.id,
                stopId: card.stop.id,
              });
            }
          }
          const l = await saveStopLabel(tx, ds.id, card.stop.start, cause, user, entry?.id);
          await audit(tx, user, 'stop.label', 'alarm-dataset', ds.id, `Labelled the stop at ${card.stop.start}: ${cause}`, {
            stopId: card.stop.id,
            stopStart: card.stop.start,
            cause,
            logbookEntryId: l.logbookEntryId,
          });
          return l;
        });
        applyStopLabel(card, label);
        return card;
      },
    );

    /** A 'fault' entry for a labelled stop, linked to the cause's code (tag, or the network writing the alarm's trigger). */
    async function logbookEntryFor(ds: AlarmDataset, card: StopCard, cause: string): Promise<EntryInput> {
      const [{ model }, { hmiAlarms }] = await Promise.all([versions.get(ds.versionId), loadRecords(db, ds.id, ['hmi-alarms'])]);
      const ctx = programContext(model, hmiAlarms);
      const cand = card.causes.find((c) => c.key === cause || c.label === cause);
      const key = cand?.key ?? cause;
      const label = cand?.label ?? cause;
      const links: EntryLink[] = [];
      const addNetwork = (k: string | undefined) => {
        const w = k ? ctx.firstWriterOf(k) : undefined;
        if (w) links.push({ kind: 'network', ref: `${w.blockId}#${w.network}`, label: `${w.blockId} · NW ${w.network}`, versionId: ds.versionId });
      };
      const alarm = [card.firstAlarm, ...card.window].find((o) => o && o.alarmId === key);
      if (/^(tag|db|addr|local):/.test(key)) {
        links.push({ kind: 'tag', ref: key, label, versionId: ds.versionId });
        addNetwork(key);
      } else if (alarm) {
        links.push({ kind: 'alarm', ref: alarm.alarmId, label: `${alarm.alarmId} ${alarm.text}`.slice(0, 300) });
        const trig = ctx.triggerKeyOf(alarm.alarmId);
        if (trig) links.push({ kind: 'tag', ref: trig, label: trig.replace(/^tag:/, ''), versionId: ds.versionId });
        addNetwork(trig);
      }
      const when = new Intl.DateTimeFormat('sv-SE', { timeZone: ds.timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(card.stop.start));
      const lines = [
        `Stop ${when} (${ds.timezone})${card.stop.durationMs !== undefined ? `, ${Math.round(card.stop.durationMs / 60000)} min` : ''}, ${card.stop.planned ? 'planned' : 'unplanned'}.`,
        `Cause: ${label}${cand && cand.key !== label ? ` (${cand.key})` : ''}`,
      ];
      if (card.firstAlarm) lines.push(`First alarm: ${card.firstAlarm.alarmId} "${card.firstAlarm.text}" at ${card.firstAlarm.raisedAt}`);
      if (card.stop.documentedCause) lines.push(`Stop list: ${card.stop.documentedCause}`);
      lines.push(`From alarm dataset "${ds.name}".`);
      const input: EntryInput = {
        machineId: ds.machineId,
        type: 'fault',
        status: 'closed',
        title: `Stop ${when}: ${label}`.slice(0, 200),
        body: lines.join('\n'),
        occurredAt: card.stop.start,
        links,
        versionId: ds.versionId,
      };
      if (card.stop.durationMs !== undefined) input.downtimeMinutes = Math.round(card.stop.durationMs / 60000);
      return input;
    }
  };
