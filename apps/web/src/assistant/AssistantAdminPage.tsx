/**
 * Admin: the assistant (Menu → AI assistant). Settings (switch on/off), the site's watchdog rules, the activity
 * record of every question, and automations (unattended runs that read and report).
 */
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssistantAutomation, AutomationInput, AutomationTrigger, WatchdogRule } from '@technician/api-contract';
import { api } from '../api/client';
import { useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { AssistantSettings, TraceView, useAssistantStatus } from './AssistantPage';
import { AiUsageTab } from './AiUsageTab';

const TABS = ['settings', 'usage', 'watchdog', 'activity', 'automations'] as const;
type Tab = (typeof TABS)[number];

export function AssistantAdminPage() {
  const t = useT();
  const status = useAssistantStatus();
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'settings';
  return (
    <section className="page">
      <h1 className="h2">{t('nav.assistantAdmin')}</h1>
      <div className="tabs" role="tablist">
        {TABS.map((x) => (
          <button key={x} type="button" role="tab" aria-selected={tab === x} className={`tab${tab === x ? ' tab-active' : ''}`} onClick={() => setParams({ tab: x })}>
            {t(`aiadm.tab.${x}`)}
          </button>
        ))}
      </div>
      {tab === 'settings' &&
        (status.isPending ? <Loading /> : status.isError ? <ErrorBox error={status.error} onRetry={() => status.refetch()} /> : <AssistantSettings status={status.data} />)}
      {tab === 'usage' && <AiUsageTab />}
      {tab === 'watchdog' && <WatchdogTab />}
      {tab === 'activity' && <ActivityTab />}
      {tab === 'automations' && <AutomationsTab tools={status.data?.tools ?? []} />}
    </section>
  );
}

function WatchdogTab() {
  const t = useT();
  const q = useQuery({ queryKey: ['assistant', 'watchdog'], queryFn: () => api.getWatchdog() });
  const [rules, setRules] = useState<WatchdogRule[] | null>(null);
  const list = rules ?? q.data?.rules ?? [];
  const save = useMutation({ mutationFn: () => api.saveWatchdog({ rules: list }), onSuccess: (s) => setRules(s.rules) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} />;
  const set = (i: number, patch: Partial<WatchdogRule>) => setRules(list.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <div className="card">
      <p className="small">{t('aiadm.wd.intro')}</p>
      {list.map((r, i) => (
        <div key={i} className="row wrap wd-rule">
          <label className="grow">
            <span className="sr-only">{t('aiadm.wd.rule')}</span>
            <input value={r.text} maxLength={500} placeholder={t('aiadm.wd.placeholder')} onChange={(e) => set(i, { text: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={r.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} /> {t('aiadm.wd.enabled')}
          </label>
          <button type="button" className="btn btn-small" onClick={() => setRules(list.filter((_, k) => k !== i))}>
            {t('aiadm.wd.remove')}
          </button>
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn" onClick={() => setRules([...list, { id: `rule-${Date.now().toString(36)}`, text: '', enabled: true }])}>
          <Icon name="plus" /> {t('aiadm.wd.add')}
        </button>
        <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
          {t('aiadm.wd.save')}
        </button>
        {save.isSuccess && <span className="small muted">{t('aiadm.wd.saved')}</span>}
      </div>
      {save.isError && <ErrorBox error={save.error} />}
    </div>
  );
}

function ActivityTab() {
  const t = useT();
  const [flagged, setFlagged] = useState(false);
  const [open, setOpen] = useState<{ cid: string; seq: number } | null>(null);
  const q = useQuery({ queryKey: ['assistant', 'activity', flagged], queryFn: () => api.assistantActivity({ flagged }) });
  const detail = useQuery({ queryKey: ['assistant', 'activity', open], queryFn: () => api.assistantActivityDetail(open!.cid, open!.seq), enabled: !!open });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} />;
  const rows = q.data;
  const usd = rows.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  return (
    <div>
      <p className="small">{t('aiadm.act.intro')}</p>
      <div className="row wrap">
        <label className="check">
          <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> {t('aiadm.act.flaggedOnly')}
        </label>
        <span className="small muted">
          {t('aiadm.act.totals', { n: rows.length, calls: rows.reduce((s, r) => s + r.toolCalls, 0), flags: rows.filter((r) => r.flags.length).length, usd: usd.toFixed(2) })}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="muted">{t('aiadm.act.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('aiadm.act.when')}</th>
                <th>{t('aiadm.act.who')}</th>
                <th>{t('aiadm.act.question')}</th>
                <th>{t('aiadm.act.actions')}</th>
                <th>{t('aiadm.act.time')}</th>
                <th>{t('aiadm.act.cost')}</th>
                <th>{t('aiadm.act.check')}</th>
                <th>{t('aiadm.act.flags')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.conversationId}-${r.seq}`} className={open?.cid === r.conversationId && open.seq === r.seq ? 'selected' : ''}>
                  <td className="nowrap">{new Date(r.createdAt).toLocaleString()}</td>
                  <td>{r.automationName ? `${r.userName} · ${r.automationName}` : r.userName}</td>
                  <td>
                    <button type="button" className="link-button" onClick={() => setOpen({ cid: r.conversationId, seq: r.seq })}>
                      {r.question.slice(0, 120)}
                    </button>
                  </td>
                  <td>
                    {r.toolCalls}
                    {r.failedCalls > 0 && <span className="muted"> ({r.failedCalls} ✗)</span>}
                  </td>
                  <td>{r.durationMs !== undefined ? `${(r.durationMs / 1000).toFixed(1)} s` : '–'}</td>
                  <td>{r.costUsd != null ? `$${r.costUsd.toFixed(3)}` : '–'}</td>
                  <td>{r.checkOk ? <Icon name="check" /> : <Icon name="warn" />}</td>
                  <td>{r.flags.map((f) => f.rule).join(', ')}{r.hold ? ` (${r.hold})` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <div className="card">
          {detail.isPending ? (
            <Loading />
          ) : detail.isError ? (
            <ErrorBox error={detail.error} />
          ) : (
            <>
              <h2 className="h4">{detail.data.question}</h2>
              <p className="small muted">
                {detail.data.userName} · {detail.data.model} · {detail.data.outcome}
              </p>
              <h3 className="h4">{t('aiadm.act.answer')}</h3>
              <pre className="ai-source-text">{detail.data.answer}</pre>
              {detail.data.trace && <TraceView trace={detail.data.trace} />}
              <h3 className="h4">{t('aiadm.act.sources')}</h3>
              <ul className="small">
                {detail.data.sources.map((s) => (
                  <li key={s.id}>
                    <strong>{s.id}</strong> {s.title} <span className="muted">· {s.tool}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const dayName = (d: number) => new Date(Date.UTC(2024, 0, d)).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }); // 2024-01-01 is a Monday

function blank(): AutomationInput {
  return { name: '', machineId: null, trigger: { kind: 'schedule', time: '07:45', days: [1, 2, 3, 4, 5] }, instruction: '', tools: null, maxToolCalls: 20, enabled: true };
}

function AutomationsTab({ tools }: { tools: string[] }) {
  const t = useT();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['assistant', 'automations'], queryFn: () => api.listAutomations() });
  const [editing, setEditing] = useState<{ id?: string; input: AutomationInput } | null>(null);
  const [token, setToken] = useState<{ id: string; token: string } | null>(null);
  const [runsOf, setRunsOf] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['assistant', 'automations'] });
  const del = useMutation({ mutationFn: (id: string) => api.deleteAutomation(id), onSuccess: refresh });
  const run = useMutation({
    mutationFn: (id: string) => api.runAutomation(id),
    onSuccess: (_r, id) => {
      refresh();
      setRunsOf(id);
      qc.invalidateQueries({ queryKey: ['assistant', 'runs', id] });
    },
  });
  const rotate = useMutation({ mutationFn: (id: string) => api.rotateAutomationToken(id), onSuccess: (r, id) => setToken({ id, token: r.hookToken }) });
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} />;
  const edit = (a: AssistantAutomation) =>
    setEditing({ id: a.id, input: { name: a.name, machineId: a.machineId, trigger: a.trigger, instruction: a.instruction, tools: a.tools, maxToolCalls: a.maxToolCalls, enabled: a.enabled } });
  return (
    <div>
      <p className="small">{t('aiadm.auto.intro')}</p>
      {token && (
        <p className="card small" role="status">
          {t('aiadm.auto.token', { url: `${location.origin}/api/assistant/hooks/${token.id}` })}
          <br />
          <code className="select-all">{token.token}</code>
        </p>
      )}
      {editing ? (
        <AutomationForm
          key={editing.id ?? 'new'}
          id={editing.id}
          initial={editing.input}
          tools={tools}
          onDone={(a) => {
            setEditing(null);
            refresh();
            if (a?.hookToken) setToken({ id: a.id, token: a.hookToken });
          }}
        />
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setEditing({ input: blank() })}>
          <Icon name="plus" /> {t('aiadm.auto.new')}
        </button>
      )}
      {list.data.length === 0 && !editing && <p className="muted">{t('aiadm.auto.empty')}</p>}
      {list.data.map((a) => (
        <div key={a.id} className="card automation">
          <div className="row wrap">
            <strong>{a.name}</strong>
            <span className="chip">{triggerText(a.trigger, t)}</span>
            {!a.enabled && <span className="chip">off</span>}
            <span className="small muted">{t('aiadm.auto.owner', { name: a.ownerName })}</span>
            {a.lastRun && (
              <span className="small muted">
                · {new Date(a.lastRun.at).toLocaleString()} {t(`aiadm.auto.status.${a.lastRun.status}`)}
              </span>
            )}
          </div>
          <p className="small">{a.instruction}</p>
          <p className="small muted">
            {a.tools ? a.tools.join(', ') : t('aiadm.auto.allTools')} · ≤ {a.maxToolCalls}
          </p>
          <div className="row wrap">
            <button type="button" className="btn btn-small" disabled={run.isPending} onClick={() => run.mutate(a.id)}>
              {run.isPending && run.variables === a.id ? t('aiadm.auto.running') : t('aiadm.auto.runNow')}
            </button>
            <button type="button" className="btn btn-small" onClick={() => setRunsOf(runsOf === a.id ? null : a.id)}>
              {t('aiadm.auto.runs')}
            </button>
            <button type="button" className="btn btn-small" onClick={() => edit(a)}>
              {t('aiadm.auto.edit')}
            </button>
            {a.trigger.kind === 'webhook' && (
              <button type="button" className="btn btn-small" onClick={() => rotate.mutate(a.id)}>
                {t('aiadm.auto.rotate')}
              </button>
            )}
            <button type="button" className="btn btn-small btn-danger" onClick={() => confirm(t('aiadm.auto.deleteConfirm', { name: a.name })) && del.mutate(a.id)}>
              {t('aiadm.auto.delete')}
            </button>
          </div>
          {runsOf === a.id && <Runs id={a.id} />}
        </div>
      ))}
      {(del.isError || run.isError || rotate.isError) && <ErrorBox error={del.error ?? run.error ?? rotate.error} />}
    </div>
  );
}

function triggerText(tr: AutomationTrigger, t: ReturnType<typeof useT>): string {
  if (tr.kind === 'schedule') return `${t('aiadm.auto.schedule')} ${tr.time} · ${tr.days.map(dayName).join(' ')}`;
  if (tr.kind === 'plc-alarm') return `${t('aiadm.auto.alarm')}${tr.match ? ` · "${tr.match}"` : ''}`;
  return t('aiadm.auto.webhook');
}

function Runs({ id }: { id: string }) {
  const t = useT();
  const q = useQuery({ queryKey: ['assistant', 'runs', id], queryFn: () => api.automationRuns(id) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data.length) return <p className="small muted">{t('aiadm.auto.noRuns')}</p>;
  return (
    <ul className="small runs">
      {q.data.map((r) => (
        <li key={r.id}>
          {new Date(r.startedAt).toLocaleString()} · {r.trigger} · {t(`aiadm.auto.status.${r.status}`)}
          {r.conversationId && (
            <>
              {' '}
              · <Link to={`/assistant?c=${r.conversationId}`}>{t('aiadm.auto.report')}</Link>
            </>
          )}
          {r.error && <span className="muted"> · {r.error}</span>}
        </li>
      ))}
    </ul>
  );
}

function AutomationForm({ id, initial, tools, onDone }: { id?: string; initial: AutomationInput; tools: string[]; onDone: (a?: AssistantAutomation) => void }) {
  const t = useT();
  const [f, setF] = useState<AutomationInput>(initial);
  const machines = useQuery({ queryKey: ['assistant', 'machines'], queryFn: () => api.listMachines() });
  const save = useMutation({ mutationFn: () => (id ? api.updateAutomation(id, f) : api.createAutomation(f)), onSuccess: (a) => onDone(a) });
  const tr = f.trigger;
  const setTrigger = (kind: AutomationTrigger['kind']) =>
    setF({ ...f, trigger: kind === 'schedule' ? { kind, time: '07:45', days: [1, 2, 3, 4, 5] } : kind === 'plc-alarm' ? { kind } : { kind } });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="card form automation-form" onSubmit={submit}>
      <label>
        {t('aiadm.auto.name')}
        <input required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      </label>
      <label>
        {t('aiadm.auto.machine')}
        <select value={f.machineId ?? ''} onChange={(e) => setF({ ...f, machineId: e.target.value || null })}>
          <option value="">{t('aiadm.auto.anyMachine')}</option>
          {(machines.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>{t('aiadm.auto.trigger')}</legend>
        {(['schedule', 'plc-alarm', 'webhook'] as const).map((k) => (
          <label key={k} className="check">
            <input type="radio" name="trigger" checked={tr.kind === k} onChange={() => setTrigger(k)} /> {t(k === 'schedule' ? 'aiadm.auto.schedule' : k === 'plc-alarm' ? 'aiadm.auto.alarm' : 'aiadm.auto.webhook')}
          </label>
        ))}
        {tr.kind === 'schedule' && (
          <div className="row wrap">
            <label>
              {t('aiadm.auto.time')}
              <input type="time" required value={tr.time} onChange={(e) => setF({ ...f, trigger: { ...tr, time: e.target.value } })} />
            </label>
            <span>{t('aiadm.auto.days')}:</span>
            {DAYS.map((d) => (
              <label key={d} className="check">
                <input
                  type="checkbox"
                  checked={tr.days.includes(d)}
                  onChange={(e) => setF({ ...f, trigger: { ...tr, days: e.target.checked ? [...tr.days, d].sort() : tr.days.filter((x) => x !== d) } })}
                />{' '}
                {dayName(d)}
              </label>
            ))}
          </div>
        )}
        {tr.kind === 'plc-alarm' && (
          <label>
            {t('aiadm.auto.match')}
            <input value={tr.match ?? ''} maxLength={200} onChange={(e) => setF({ ...f, trigger: { kind: 'plc-alarm', match: e.target.value } })} />
          </label>
        )}
      </fieldset>
      <label>
        {t('aiadm.auto.instruction')}
        <textarea required rows={3} maxLength={2000} placeholder={t('aiadm.auto.instructionPh')} value={f.instruction} onChange={(e) => setF({ ...f, instruction: e.target.value })} />
      </label>
      <fieldset>
        <legend>{t('aiadm.auto.tools')}</legend>
        <label className="check">
          <input type="checkbox" checked={f.tools == null} onChange={(e) => setF({ ...f, tools: e.target.checked ? null : [] })} /> {t('aiadm.auto.allTools')}
        </label>
        {f.tools != null && (
          <div className="tool-grid">
            {tools.map((n) => (
              <label key={n} className="check small">
                <input type="checkbox" checked={f.tools!.includes(n)} onChange={(e) => setF({ ...f, tools: e.target.checked ? [...f.tools!, n] : f.tools!.filter((x) => x !== n) })} /> <code>{n}</code>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="row wrap">
        <label>
          {t('aiadm.auto.maxSteps')}
          <input type="number" min={1} max={40} value={f.maxToolCalls ?? 20} onChange={(e) => setF({ ...f, maxToolCalls: Number(e.target.value) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={f.enabled !== false} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> {t('aiadm.auto.enabled')}
        </label>
      </div>
      <div className="row">
        <button className="btn btn-primary" disabled={save.isPending}>
          {id ? t('aiadm.auto.save') : t('aiadm.auto.create')}
        </button>
        <button type="button" className="btn" onClick={() => onDone()}>
          {t('aiadm.auto.cancel')}
        </button>
      </div>
      {save.isError && <ErrorBox error={save.error} />}
    </form>
  );
}
