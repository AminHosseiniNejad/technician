import { useQuery } from '@tanstack/react-query';
import type { AlarmCapture, PlcEvent } from '@technician/api-contract';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Loading } from '../util/Status';
import { TrendChart } from './TrendsView';

const show = (v: unknown) => (v === null || v === undefined ? '—' : String(v));

/**
 * F1 live: what the gateway recorded around one PLC alarm (30 s before to 10 s after) and the alarm's conditions
 * evaluated at the alarm time. Unknown stays unknown: not sampled, or not decidable from outside the PLC.
 */
export function AlarmCaptureView({ machineId, event, onClose }: { machineId: string; event: PlcEvent; onClose: () => void }) {
  const { t, locale } = useI18n();
  const q = useQuery({ queryKey: ['alarm-capture', machineId, event.seq], queryFn: () => api.alarmCapture(machineId, event.seq), staleTime: 60_000 });
  return (
    <section className="panel capture" aria-labelledby={`cap-${event.seq}`}>
      <div className="row capture-head">
        <h3 id={`cap-${event.seq}`} className="h3">
          {t('online.cap.title', { text: event.text })}
        </h3>
        <button type="button" className="btn btn-small" onClick={onClose}>
          {t('app.close')}
        </button>
      </div>
      {q.isPending ? <Loading /> : q.isError ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : <CaptureBody c={q.data} locale={locale} />}
    </section>
  );
}

function CaptureBody({ c, locale }: { c: AlarmCapture; locale: string }) {
  const { t } = useI18n();
  const e = c.evaluation;
  return (
    <>
      <p className="small muted">
        {formatDateTime(c.from, locale)} – {formatDateTime(c.to, locale)}
        {c.alarm && (
          <>
            {' · '}
            {t('online.cap.alarm', { id: c.alarm.id, trigger: c.alarm.trigger?.label ?? '—' })}
          </>
        )}
      </p>
      {c.series.length > 0 && <TrendChart series={c.series} t0={Date.parse(c.from)} t1={Date.parse(c.to)} events={[c.event]} locale={locale} title={c.event.text} />}
      {e && (
        <>
          <h4 className="h4">{t('online.cap.logic')}</h4>
          <ul className="capture-writers">
            {e.writers.map((w, i) => (
              <li key={i}>
                <code>{w.text}</code> <span className="small muted">{w.blockId} #{w.network}</span> <Verdict v={w.result} />
              </li>
            ))}
          </ul>
          <h4 className="h4">{t('online.cap.conditions')}</h4>
          <table className="table capture-table">
            <thead>
              <tr>
                <th>{t('online.cap.condition')}</th>
                <th>{t('online.cap.value')}</th>
                <th>{t('online.cap.fulfilled')}</th>
              </tr>
            </thead>
            <tbody>
              {e.conditions.map((x) => (
                <tr key={x.key} className={x.fulfilled === false ? 'cap-false' : x.fulfilled ? 'cap-true' : ''}>
                  <td>
                    {x.negated ? 'NOT ' : ''}
                    {x.label}
                    {x.channel && <span className="small muted"> · {x.channel}</span>}
                  </td>
                  <td className="mono">{show(x.value)}</td>
                  <td>
                    <Verdict v={x.fulfilled} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <ul className="small muted capture-notes">
        {c.notes.map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </>
  );
}

function Verdict({ v }: { v?: boolean }) {
  const { t } = useI18n();
  if (v === undefined) return <span className="badge">{t('online.cap.unknown')}</span>;
  return <span className={`badge ${v ? 'badge-ok' : 'badge-bad'}`}>{v ? t('online.cap.yes') : t('online.cap.no')}</span>;
}
