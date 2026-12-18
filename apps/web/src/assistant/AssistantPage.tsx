/**
 * R4 F11: the assistant. Every answer is built from the app's own records; each sentence cites a source shown in
 * the evidence panel with a link to check it. AI notice (AI Act Art. 50) on the page and in saved copies.
 */
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssistantConversationDetail, AssistantModelOption, AssistantSource, AssistantStatus, AssistantTrace, AssistantTurn } from '@technician/api-contract';
import { AssistantChart } from './AssistantChart';
import { api } from '../api/client';
import { useUser } from '../auth/AuthContext';
import { useI18n, useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { UsageLine } from './UsageLine';

const statusKey = ['assistant', 'status'] as const;
export const useAssistantStatus = () => useQuery({ queryKey: statusKey, queryFn: () => api.assistantStatus(), staleTime: 60_000 });

export function AssistantPage() {
  const t = useT();
  const user = useUser();
  const status = useAssistantStatus();
  if (status.isPending) return <Loading />;
  if (status.isError) return <ErrorBox error={status.error} onRetry={() => status.refetch()} />;
  const st = status.data;
  if (!st.enabled) {
    return (
      <section className="page assistant-page">
        <h1 className="h2">{t('ai.title')}</h1>
        {user?.role === 'admin' ? <AssistantSettings status={st} /> : <p className="muted">{st.available ? t('ai.offUser') : t('ai.unavailable')}</p>}
      </section>
    );
  }
  return <AssistantChat />;
}

/** v0.14: the machine's "AI assistant" tab: the same assistant, about this machine only. */
export function MachineAssistantTab() {
  const t = useT();
  const user = useUser();
  const { machineId = '', versionId } = useParams();
  const status = useAssistantStatus();
  if (status.isPending) return <Loading />;
  if (status.isError) return <ErrorBox error={status.error} onRetry={() => status.refetch()} />;
  const st = status.data;
  if (!st.enabled) {
    return (
      <section className="page-section assistant-page">
        <h2>{t('ai.title')}</h2>
        {user?.role === 'admin' ? <AssistantSettings status={st} /> : <p className="muted">{st.available ? t('ai.offUser') : t('ai.unavailable')}</p>}
      </section>
    );
  }
  return <AssistantChat fixedMachineId={machineId} versionId={versionId} />;
}

const MODEL_KEY = 'technician.aiModel';

/** v0.14: "Claude Haiku 5.5 · Basic · $0.10 in / $0.50 out per million tokens". */
function modelText(t: ReturnType<typeof useT>, m: AssistantModelOption): string {
  const price =
    m.inputUsdPerMTok != null && m.outputUsdPerMTok != null ? t('ai.models.price', { in: m.inputUsdPerMTok.toFixed(2), out: m.outputUsdPerMTok.toFixed(2) }) : t('ai.models.priceUnknown');
  return `${m.label} · ${t(`ai.tier.${m.tier}`)} · ${price}`;
}

/** v0.14: the user's model pick, kept in this browser; falls back to the default when no longer offered. */
function useModelPick(status: AssistantStatus | undefined): [string | undefined, (m: string) => void] {
  const [pick, setPick] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(MODEL_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const offered = status?.models ?? [];
  const current = pick && offered.some((m) => m.id === pick) ? pick : status?.defaultModel;
  const set = (m: string) => {
    setPick(m);
    try {
      localStorage.setItem(MODEL_KEY, m);
    } catch {
      /* storage blocked */
    }
  };
  return [current, set];
}

/** v0.14 admin: no provider on the server yet: the .env lines, the restart, and a button to check again. */
function AssistantSetup() {
  const t = useT();
  const status = useAssistantStatus();
  const [checked, setChecked] = useState(false);
  const env = 'TECHNICIAN_AI_PROVIDER=anthropic\nTECHNICIAN_AI_API_KEY=sk-ant-...\nTECHNICIAN_AI_MODEL=claude-opus-5-5';
  const restart = 'docker compose -f deploy/compose.yaml --env-file deploy/.env up -d';
  return (
    <div className="card assistant-settings">
      <h2 className="h4">{t('ai.setup.title')}</h2>
      <p>{t('ai.setup.intro')}</p>
      <ol>
        <li>
          {t('ai.setup.step1')}
          <pre className="mono">{env}</pre>
        </li>
        <li>
          {t('ai.setup.step2')}
          <pre className="mono">{restart}</pre>
        </li>
        <li>{t('ai.setup.step3')}</li>
      </ol>
      <button
        type="button"
        className="btn btn-primary"
        disabled={status.isFetching}
        onClick={async () => {
          await status.refetch();
          setChecked(true);
        }}
      >
        <Icon name="sync" /> {t('ai.setup.check')}
      </button>
      {checked && !status.isFetching && !status.data?.available && <p className="small muted">{t('ai.setup.still')}</p>}
    </div>
  );
}

/** Admin: switch the assistant on or off after seeing where the data goes; v0.14: the models users may pick. */
export function AssistantSettings({ status }: { status: AssistantStatus }) {
  const t = useT();
  const qc = useQueryClient();
  const [ack, setAck] = useState(false);
  const [offered, setOffered] = useState<string[] | null>(null);
  const [def, setDef] = useState<string | null>(null);
  const chosen = offered ?? status.models?.map((m) => m.id) ?? [];
  const chosenDefault = def && chosen.includes(def) ? def : chosen.includes(status.defaultModel ?? '') ? status.defaultModel! : chosen[0];
  const catalogue = status.catalogue ?? [];
  const models = catalogue.length > 1 && chosen.length && chosenDefault ? { offered: chosen, default: chosenDefault } : undefined;
  const newSet = !!offered && [...offered].sort().join() !== (status.models ?? []).map((m) => m.id).sort().join();
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.setAssistant({ enabled, acknowledgeDataTransfer: enabled ? ack : undefined, models }),
    onSuccess: (s) => {
      qc.setQueryData(statusKey, s);
      setOffered(null);
      setDef(null);
      setAck(false);
    },
  });
  if (!status.available) return <AssistantSetup />;
  const p = status.provider!;
  return (
    <div className="card assistant-settings">
      <p>{t('ai.adminIntro')}</p>
      <dl className="kv">
        <dt>{t('ai.provider')}</dt>
        <dd>{p.provider}</dd>
        <dt>{t('ai.model')}</dt>
        <dd>
          <code>{p.model}</code>
        </dd>
        <dt>{t('ai.endpoint')}</dt>
        <dd>
          <code>{p.endpoint}</code>
        </dd>
        <dt>{t('ai.region')}</dt>
        <dd>{p.region}</dd>
      </dl>
      <p className="small muted">{t('ai.dataNote')}</p>
      {catalogue.length > 1 && (
        <fieldset className="ai-models">
          <legend className="h4">{t('ai.models.title')}</legend>
          <p className="small">{t('ai.models.intro')}</p>
          {catalogue.map((m) => (
            <label key={m.id} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(m.id)}
                onChange={(e) => setOffered(e.target.checked ? [...chosen, m.id] : chosen.filter((x) => x !== m.id))}
              />{' '}
              {modelText(t, m)}
              {m.note && <span className="small muted"> ({m.note})</span>}
            </label>
          ))}
          <label>
            {t('ai.models.default')}
            <select value={chosenDefault ?? ''} onChange={(e) => setDef(e.target.value)}>
              {catalogue
                .filter((m) => chosen.includes(m.id))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
            </select>
          </label>
          {status.enabled && (
            <div className="row">
              <button type="button" className="btn" disabled={!models || (newSet && !ack) || save.isPending} onClick={() => save.mutate(true)}>
                {t('ai.models.save')}
              </button>
              {save.isSuccess && <span className="small muted">{t('ai.models.saved')}</span>}
            </div>
          )}
          {status.enabled && newSet && <p className="small warn-text">{t('ai.models.newSet')}</p>}
        </fieldset>
      )}
      {status.providerChanged !== undefined && (
        <p className="warn-text" role="alert">
          <Icon name="warn" />{' '}
          {status.providerChanged
            ? t('ai.providerChanged', {
                approved: `${status.providerChanged.provider}, ${status.providerChanged.model}, ${status.providerChanged.endpoint}, ${status.providerChanged.region}`,
              })
            : t('ai.providerChangedUnknown')}
        </p>
      )}
      {status.enabled ? (
        <>
          {newSet && (
            <label className="check">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {t('ai.ack')}
            </label>
          )}
          <button className="btn" onClick={() => save.mutate(false)} disabled={save.isPending}>
            {t('ai.switchOff')}
          </button>
        </>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {t('ai.ack')}
          </label>
          <button className="btn btn-primary" onClick={() => save.mutate(true)} disabled={!ack || (catalogue.length > 1 && !models) || save.isPending}>
            {t('ai.switchOn')}
          </button>
        </>
      )}
      {status.changedAt && (
        <p className="small muted">
          {t('ai.changed', { who: status.changedBy ?? '?', when: new Date(status.changedAt).toLocaleString() })}
        </p>
      )}
      {save.isError && <ErrorBox error={save.error} />}
    </div>
  );
}

/**
 * The chat. On the main AI assistant page any machine can be the context (?machine=); v0.14: in a machine's
 * "AI assistant" tab the machine is fixed, the history shows that machine's conversations only, and the version open
 * in the tab is sent as context.
 */
export function AssistantChat({ fixedMachineId, versionId }: { fixedMachineId?: string; versionId?: string } = {}) {
  const t = useT();
  const qc = useQueryClient();
  const user = useUser();
  const [params, setParams] = useSearchParams();
  const { locale } = useI18n();
  const embedded = !!fixedMachineId;
  const machineParam = fixedMachineId ?? params.get('machine') ?? undefined;
  const conversationId = params.get('c') ?? undefined;
  const [question, setQuestion] = useState('');
  const [selected, setSelected] = useState<{ seq: number; source: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const status = useAssistantStatus();
  const [model, setModel] = useModelPick(status.data);
  const offered = status.data?.models ?? [];

  const list = useQuery({ queryKey: ['assistant', 'conversations', fixedMachineId ?? 'all'], queryFn: () => api.assistantConversations(fixedMachineId) });
  const conv = useQuery({ queryKey: ['assistant', 'conversation', conversationId], queryFn: () => api.assistantConversation(conversationId!), enabled: !!conversationId });
  const machines = useQuery({ queryKey: ['assistant', 'machines'], queryFn: () => api.listMachines() });
  const machineId = conv.data?.machineId ?? machineParam;
  const machineName = machines.data?.find((m) => m.id === machineId)?.name;

  const askM = useMutation({
    mutationFn: (q: string) =>
      api.askAssistant({
        question: q,
        conversationId,
        machineId: conversationId ? undefined : machineParam,
        ...(offered.length > 1 && model ? { model } : {}),
        ...(embedded && versionId ? { versionId } : {}),
        locale,
      }),
    onSuccess: (turn) => {
      setQuestion('');
      qc.invalidateQueries({ queryKey: ['assistant', 'conversations'] });
      qc.invalidateQueries({ queryKey: ['assistant', 'conversation', turn.conversationId] });
      if (turn.conversationId !== conversationId) setParams({ c: turn.conversationId }, { replace: false });
      setSelected(null);
    },
  });
  const items = conv.data?.items ?? [];
  // block body: newer browsers return a Promise from scrollIntoView, and an effect must return nothing or a cleanup
  // function (returning the Promise crashed the page: "destroy is not a function")
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [items.length, askM.isPending]);
  // the question box grows with the text (up to the CSS max-height, then it scrolls)
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [question]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q && !askM.isPending) askM.mutate(q);
  };
  const current = selected ? items.find((i) => i.seq === selected.seq) : items[items.length - 1];

  return (
    <section className={embedded ? 'page-section assistant-page assistant-embedded' : 'page assistant-page'}>
      <div className="row wrap assistant-head">
        {embedded ? <h2>{t('ai.title')}</h2> : <h1 className="h2">{t('ai.title')}</h1>}
        {machineName && !embedded && <span className="chip">{t('ai.about', { name: machineName })}</span>}
        <button type="button" className="btn btn-small" onClick={() => setParams(embedded ? {} : machineId ? { machine: machineId } : {})}>
          <Icon name="plus" /> {t('ai.new')}
        </button>
        {user?.role === 'admin' && (
          <Link className="btn btn-small" to="/admin/assistant">
            <Icon name="shield" /> {t('ai.adminLink')}
          </Link>
        )}
      </div>
      <p className="ai-notice small" role="note">
        <Icon name="warn" /> {t('ai.notice')}
      </p>
      <div className="assistant-grid">
        <nav className="assistant-history" aria-label={t('ai.history')}>
          <h2 className="h4">{t('ai.history')}</h2>
          {(list.data ?? []).map((c) => (
            <Link key={c.id} to={`?c=${c.id}`} className={`menu-item${c.id === conversationId ? ' active' : ''}`}>
              {c.hold && <Icon name="warn" />} {c.title}
              <span className="small muted"> · {new Date(c.updatedAt).toLocaleDateString()}</span>
            </Link>
          ))}
          {list.data?.length === 0 && <p className="small muted">{t('ai.noHistory')}</p>}
        </nav>
        <div className="assistant-chat">
          {conv.isError && <ErrorBox error={conv.error} />}
          {conv.data?.automationId && <p className="chip">{t('ai.report')}</p>}
          {conv.data?.usage && items.length > 1 && (
            <p className="ai-usage-total">
              <UsageLine usage={conv.data.usage} label={t('usage.conversation')} />
            </p>
          )}
          {items.length === 0 && !askM.isPending && <p className="muted">{t('ai.empty')}</p>}
          {items.map((it) => (
            <TurnView
              key={it.seq}
              turn={it}
              machineId={machineId}
              canSave={user?.role !== 'viewer'}
              selected={selected?.seq === it.seq ? selected.source : undefined}
              onSource={(source) => setSelected({ seq: it.seq, source })}
            />
          ))}
          {askM.isPending && (
            <div className="ai-turn">
              <p className="ai-q">{question}</p>
              <p className="muted">
                <Icon name="sync" /> {t('ai.reading')}
              </p>
            </div>
          )}
          {askM.isError && <ErrorBox error={askM.error} />}
          <div ref={endRef} />
          {conv.data?.hold && <HoldBanner conversation={conv.data} />}
          <form className="ai-form" onSubmit={submit} hidden={!!conv.data?.hold}>
            <label className="sr-only" htmlFor="ai-q">
              {t('ai.ask')}
            </label>
            {/* v0.14: a full-width box that shows a long question (1,000+ characters) whole: 6 lines, growing with the text */}
            <textarea
              id="ai-q"
              ref={inputRef}
              rows={6}
              maxLength={2000}
              value={question}
              placeholder={t('ai.placeholder')}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) submit(e);
              }}
            />
            <div className="ai-form-bar">
            <span className={`small ${question.length > 1800 ? 'warn-text' : 'muted'}`} aria-live="polite">
              {question.length} / 2000
            </span>
            {offered.length > 1 && (
              <label className="ai-model-pick small" title={t('ai.pickHint')}>
                {t('ai.pick')}{' '}
                <select value={model ?? ''} onChange={(e) => setModel(e.target.value)} disabled={askM.isPending}>
                  {offered.map((m) => (
                    <option key={m.id} value={m.id}>
                      {modelText(t, m)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button className="btn btn-primary" disabled={!question.trim() || askM.isPending}>
              {t('ai.ask')}
            </button>
            </div>
          </form>
        </div>
        <aside className="assistant-evidence" aria-label={t('ai.evidence')}>
          <h2 className="h4">{t('ai.evidence')}</h2>
          {current ? <Evidence sources={current.sources} consulted={current.consulted} selected={selected?.seq === current.seq ? selected.source : undefined} /> : <p className="small muted">{t('ai.evidenceEmpty')}</p>}
        </aside>
      </div>
    </section>
  );
}

function TurnView(p: { turn: AssistantTurn; machineId?: string; canSave: boolean; selected?: string; onSource: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { turn } = p;
  const refresh = () => qc.invalidateQueries({ queryKey: ['assistant', 'conversation', turn.conversationId] });
  const rate = useMutation({ mutationFn: (r: 1 | -1) => api.rateAssistant(turn.conversationId, turn.seq, { rating: r }), onSuccess: refresh });
  const save = useMutation({ mutationFn: () => api.saveAssistantToLogbook(turn.conversationId, turn.seq, p.machineId), onSuccess: refresh });
  const failed = new Set(turn.check.problems.map((x) => x.sentence));
  return (
    <article className="ai-turn">
      <p className="ai-q">{turn.question}</p>
      {turn.outcome === 'refusal' ? (
        <p className="muted">{t('ai.refused')}</p>
      ) : (
        <div className="ai-a">
          <AnswerText text={turn.answer} onSource={p.onSource} selected={p.selected} />
        </div>
      )}
      {turn.sources
        .filter((s) => s.chart)
        .map((s) => (
          <AssistantChart key={s.id} chart={s.chart!} id={s.id} />
        ))}
      {!turn.check.ok && turn.outcome !== 'refusal' && (
        <div className="ai-unverified" role="alert">
          <strong>{t('ai.unverified')}</strong>
          <ul>
            {[...failed].slice(0, 8).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="row wrap small ai-actions">
        <span className="muted">
          {t('ai.meta', { model: turn.model, n: turn.consulted })} · {new Date(turn.createdAt).toLocaleString()}
        </span>
        {turn.usage && <UsageLine usage={turn.usage} />}
        <button type="button" className={`btn btn-small${turn.rating === 1 ? ' active' : ''}`} aria-pressed={turn.rating === 1} onClick={() => rate.mutate(1)} title={t('ai.good')}>
          <Icon name="check" />
        </button>
        <button type="button" className={`btn btn-small${turn.rating === -1 ? ' active' : ''}`} aria-pressed={turn.rating === -1} onClick={() => rate.mutate(-1)} title={t('ai.bad')}>
          <Icon name="cross" />
        </button>
        {p.canSave && turn.outcome === 'answer' && turn.answer && (
          turn.logbookEntryId ? (
            p.machineId ? <Link to={`/machines/${p.machineId}/logbook/${turn.logbookEntryId}`}>{t('ai.saved')}</Link> : <span>{t('ai.saved')}</span>
          ) : (
            <button type="button" className="btn btn-small" disabled={!p.machineId || save.isPending} title={p.machineId ? undefined : t('ai.saveNeedsMachine')} onClick={() => save.mutate()}>
              <Icon name="book" /> {t('ai.save')}
            </button>
          )
        )}
      </div>
      {turn.flags.length > 0 && (
        <ul className="ai-flags small" aria-label={t('ai.flag.title')}>
          {turn.flags.map((f) => (
            <li key={f.rule}>
              <Icon name="warn" /> {t('ai.flag.rule', { rule: f.rule })}: {f.reason}
            </li>
          ))}
        </ul>
      )}
      {turn.trace && <TraceView trace={turn.trace} />}
      {(rate.isError || save.isError) && <ErrorBox error={rate.error ?? save.error} />}
    </article>
  );
}

/** What the assistant did for this answer: every tool call with time and result, model calls, cost estimate. */
export function TraceView({ trace }: { trace: AssistantTrace }) {
  const t = useT();
  const failed = trace.steps.filter((s) => !s.ok).length;
  return (
    <details className="ai-trace small">
      <summary>
        {t('ai.trace.summary', { n: trace.steps.length, s: (trace.durationMs / 1000).toFixed(1) })}
        {failed > 0 && <> · {t('ai.trace.failed', { n: failed })}</>}
        {trace.costUsd !== null && <> · {t('ai.trace.cost', { usd: trace.costUsd.toFixed(3) })}</>}
      </summary>
      <h3 className="sr-only">{t('ai.trace.title')}</h3>
      <ol>
        {trace.steps.map((s, i) => (
          <li key={i} className={s.ok ? '' : 'ai-trace-failed'}>
            <code>{s.tool}</code> <span className="muted">{JSON.stringify(s.args).slice(0, 160)}</span> · {s.ms} ms {s.ok ? (s.sourceId ? `→ ${s.sourceId}` : '') : `✗ ${s.error ?? ''}`}
          </li>
        ))}
      </ol>
      <p className="muted">
        {t('ai.trace.model')}: {trace.modelCalls.map((m) => `${m.model} ${(m.ms / 1000).toFixed(1)} s`).join(' · ')}
      </p>
      {trace.watchdogNote && <p className="muted">{t('ai.trace.watchdogNote', { note: trace.watchdogNote })}</p>}
    </details>
  );
}

function HoldBanner({ conversation }: { conversation: AssistantConversationDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: (d: 'continue' | 'stop') => api.decideAssistantHold(conversation.id, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['assistant', 'conversation', conversation.id] });
      qc.invalidateQueries({ queryKey: ['assistant', 'conversations'] });
    },
  });
  if (conversation.hold === 'stopped') return <p className="ai-hold" role="status">{t('ai.flag.stopped')}</p>;
  return (
    <div className="ai-hold" role="alert">
      <strong>
        <Icon name="warn" /> {t('ai.flag.title')}
      </strong>
      <p className="small">{t('ai.flag.body')}</p>
      <div className="row">
        <button type="button" className="btn btn-danger" disabled={decide.isPending} onClick={() => decide.mutate('stop')}>
          {t('ai.flag.stop')}
        </button>
        <button type="button" className="btn" disabled={decide.isPending} onClick={() => decide.mutate('continue')}>
          {t('ai.flag.continue')}
        </button>
      </div>
      {decide.isError && <ErrorBox error={decide.error} />}
    </div>
  );
}

const TOKEN = /(\[S\d+(?:\s*,\s*S\d+)*\]|`[^`\n]+`|\*\*[^*\n]+\*\*)/g;

function inline(line: string, onSource: (id: string) => void, selected?: string): ReactNode[] {
  return line.split(TOKEN).map((part, i) => {
    if (/^\[S\d/.test(part)) {
      return (
        <Fragment key={i}>
          {part
            .slice(1, -1)
            .split(/\s*,\s*/)
            .map((id) => (
              <button key={id} type="button" className={`cite${selected === id ? ' active' : ''}`} onClick={() => onSource(id)} aria-label={id}>
                {id}
              </button>
            ))}
        </Fragment>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 3) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/** A small subset of Markdown: paragraphs, lists, headings, code blocks; citations become buttons. */
function AnswerText({ text, onSource, selected }: { text: string; onSource: (id: string) => void; selected?: string }) {
  const out: ReactNode[] = [];
  const lines = text.split(/\r?\n/);
  let list: ReactNode[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`l${out.length}`}>{list}</ul>);
    list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*```/.test(l)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i]!)) code.push(lines[i]!);
      out.push(<pre key={`c${i}`}>{code.join('\n')}</pre>);
      continue;
    }
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (li) {
      list.push(<li key={i}>{inline(li[1]!, onSource, selected)}</li>);
      continue;
    }
    flush();
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) out.push(<h3 key={i} className="h4">{inline(h[1]!, onSource, selected)}</h3>);
    else if (l.trim()) out.push(<p key={i}>{inline(l, onSource, selected)}</p>);
  }
  flush();
  return <>{out}</>;
}

function Evidence({ sources, consulted, selected }: { sources: AssistantSource[]; consulted: number; selected?: string }) {
  const t = useT();
  const refs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (selected) refs.current.get(selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  if (!sources.length) return <p className="small muted">{t('ai.noSources')}</p>;
  return (
    <>
      <p className="small muted">{t('ai.consulted', { cited: sources.length, n: consulted })}</p>
      {sources.map((s) => (
        <details
          key={s.id}
          className={`ai-source${selected === s.id ? ' active' : ''}`}
          open={selected === s.id}
          ref={(el) => {
            if (el) refs.current.set(s.id, el);
          }}
        >
          <summary>
            <strong>{s.id}</strong> {s.title} <span className="small muted">· {s.tool}</span>
          </summary>
          {s.link && (
            <p>
              <Link to={s.link}>
                <Icon name="external" /> {t('ai.open')}
              </Link>
            </p>
          )}
          {s.chart && <AssistantChart chart={s.chart} id={s.id} />}
          <pre className="ai-source-text">{pretty(s.text)}</pre>
        </details>
      ))}
    </>
  );
}

function pretty(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 1).slice(0, 20_000);
  } catch {
    return s.slice(0, 20_000);
  }
}
