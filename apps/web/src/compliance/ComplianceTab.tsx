import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { MachineCompliance } from '@technician/api-contract';
import { api, isMock } from '../api/client';
import { qk, useCompliance, useMachine } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { downloadUrl } from '../util/download';
import { formatDate } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';

type Doc = NonNullable<MachineCompliance['doc']>;

/** Strip empty strings and rows so the stored record stays clean. */
export function cleanCompliance(c: MachineCompliance): MachineCompliance {
  const s = (v?: string) => (v && v.trim() ? v.trim() : undefined);
  const out: MachineCompliance = {
    manufacturer: s(c.manufacturer),
    manufacturerAddress: s(c.manufacturerAddress),
    model: s(c.model),
    yearOfConstruction: c.yearOfConstruction || undefined,
    contactEmail: s(c.contactEmail),
    contactPhone: s(c.contactPhone),
    ceMarked: !!c.ceMarked,
    publicSbom: !!c.publicSbom,
  };
  const d = c.doc;
  if (d) {
    const doc: Doc = {
      directives: d.directives.map((x) => x.trim()).filter(Boolean),
      standards: d.standards.map((x) => x.trim()).filter(Boolean),
      place: s(d.place),
      date: s(d.date),
      signatoryRole: s(d.signatoryRole),
    };
    if (doc.directives.length || doc.standards.length || doc.place || doc.date || doc.signatoryRole) out.doc = doc;
  }
  for (const k of Object.keys(out) as (keyof MachineCompliance)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** "Efterlevnad": nameplate and declaration-of-conformity data shown on the public QR page. */
export function ComplianceTab() {
  const { t, locale } = useI18n();
  const { machineId = '' } = useParams();
  const admin = useIsAdmin();
  const machine = useMachine(machineId);
  const comp = useCompliance(machineId);
  if (comp.isPending) return <Loading />;
  if (comp.isError) return <ErrorBox error={comp.error} onRetry={() => comp.refetch()} />;
  const pack = () => downloadUrl(api.compliancePackUrl(machineId), isMock ? `compliance-pack-${machine.data?.serial ?? machineId}.json` : undefined);
  return (
    <div className="page-section compliance">
      <div className="page-head">
        <h2>{t('comp.title')}</h2>
        <div className="row">
          {machine.data && (
            <a className="btn" href={`/m/${machine.data.publicSlug}`} target="_blank" rel="noopener">
              <Icon name="external" /> {t('comp.viewPublic')}
            </a>
          )}
          {admin && (
            <button type="button" className="btn" onClick={pack}>
              <Icon name="download" /> {t('comp.pack')}
            </button>
          )}
        </div>
      </div>
      <p className="muted">{t('comp.intro')}</p>
      {admin ? <ComplianceForm machineId={machineId} initial={comp.data} /> : <ComplianceView c={comp.data} locale={locale} />}
    </div>
  );
}

function ComplianceView({ c, locale }: { c: MachineCompliance; locale: string }) {
  const { t } = useI18n();
  return (
    <dl className="kv panel">
      <dt>{t('comp.manufacturer')}</dt>
      <dd>{c.manufacturer ?? '–'}</dd>
      <dt>{t('comp.address')}</dt>
      <dd>{c.manufacturerAddress ?? '–'}</dd>
      <dt>{t('comp.model')}</dt>
      <dd>{c.model ?? '–'}</dd>
      <dt>{t('comp.year')}</dt>
      <dd>{c.yearOfConstruction ?? '–'}</dd>
      <dt>{t('comp.ce')}</dt>
      <dd>{c.ceMarked ? t('comp.yes') : t('comp.no')}</dd>
      <dt>{t('comp.directives')}</dt>
      <dd>{c.doc?.directives.join(', ') || '–'}</dd>
      <dt>{t('comp.standards')}</dt>
      <dd>{c.doc?.standards.join(', ') || '–'}</dd>
      <dt>{t('comp.placeDate')}</dt>
      <dd>{[c.doc?.place, formatDate(c.doc?.date, locale)].filter(Boolean).join(', ') || '–'}</dd>
      <dt>{t('comp.signatoryRole')}</dt>
      <dd>{c.doc?.signatoryRole ?? '–'}</dd>
      <dt>{t('comp.publicSbom')}</dt>
      <dd>{c.publicSbom ? t('comp.yes') : t('comp.no')}</dd>
    </dl>
  );
}

function ListEditor({ label, items, onChange, placeholder, addLabel }: { label: string; items: string[]; onChange: (v: string[]) => void; placeholder: string; addLabel: string }) {
  const { t } = useI18n();
  return (
    <fieldset className="field list-editor">
      <legend>{label}</legend>
      <ul>
        {items.map((v, i) => (
          <li key={i} className="row">
            <input
              value={v}
              placeholder={placeholder}
              aria-label={`${label} ${i + 1}`}
              onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <button type="button" className="btn btn-icon" aria-label={t('comp.removeRow', { n: i + 1 })} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-small" onClick={() => onChange([...items, ''])}>
        <Icon name="plus" /> {addLabel}
      </button>
    </fieldset>
  );
}

function ComplianceForm({ machineId, initial }: { machineId: string; initial: MachineCompliance }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [c, setC] = useState<MachineCompliance>(initial);
  useEffect(() => {
    setC(initial);
  }, [initial]);
  const doc: Doc = c.doc ?? { directives: [], standards: [] };
  const setDoc = (patch: Partial<Doc>) => setC({ ...c, doc: { ...doc, ...patch } });
  const save = useMutation({
    mutationFn: () => api.putCompliance(machineId, cleanCompliance(c)),
    onSuccess: (saved) => qc.setQueryData(qk.compliance(machineId), saved),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const text = (key: 'manufacturer' | 'manufacturerAddress' | 'model' | 'contactEmail' | 'contactPhone', label: string, type = 'text', autoComplete?: string) => (
    <label className="field">
      <span>{label}</span>
      <input type={type} autoComplete={autoComplete} value={c[key] ?? ''} onChange={(e) => setC({ ...c, [key]: e.target.value })} />
    </label>
  );
  return (
    <form className="form" onSubmit={submit}>
      <section className="panel">
        <h3>{t('comp.nameplate')}</h3>
        <div className="form-grid">
          {text('manufacturer', t('comp.manufacturer'), 'text', 'organization')}
          {text('model', t('comp.model'))}
          <label className="field">
            <span>{t('comp.year')}</span>
            <input
              type="number"
              inputMode="numeric"
              min={1900}
              max={2100}
              value={c.yearOfConstruction ?? ''}
              onChange={(e) => setC({ ...c, yearOfConstruction: e.target.value ? Number(e.target.value) : undefined })}
            />
          </label>
        </div>
        <label className="field">
          <span>{t('comp.address')}</span>
          <textarea rows={2} value={c.manufacturerAddress ?? ''} onChange={(e) => setC({ ...c, manufacturerAddress: e.target.value })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={!!c.ceMarked} onChange={(e) => setC({ ...c, ceMarked: e.target.checked })} />
          {t('comp.ce')}
        </label>
      </section>
      <section className="panel">
        <h3>{t('comp.contact')}</h3>
        <p className="small muted">{t('comp.contactHint')}</p>
        <div className="form-grid">
          {text('contactEmail', t('comp.email'), 'email', 'email')}
          {text('contactPhone', t('comp.phone'), 'tel', 'tel')}
        </div>
      </section>
      <section className="panel">
        <h3>{t('comp.doc')}</h3>
        <ListEditor label={t('comp.directives')} items={doc.directives} onChange={(directives) => setDoc({ directives })} placeholder="2006/42/EG Maskindirektivet" addLabel={t('comp.addDirective')} />
        <ListEditor label={t('comp.standards')} items={doc.standards} onChange={(standards) => setDoc({ standards })} placeholder="EN ISO 12100:2010" addLabel={t('comp.addStandard')} />
        <div className="form-grid">
          <label className="field">
            <span>{t('comp.place')}</span>
            <input value={doc.place ?? ''} onChange={(e) => setDoc({ place: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('comp.date')}</span>
            <input type="date" value={doc.date ?? ''} onChange={(e) => setDoc({ date: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('comp.signatoryRole')}</span>
            <input value={doc.signatoryRole ?? ''} placeholder={t('comp.signatoryRolePh')} onChange={(e) => setDoc({ signatoryRole: e.target.value })} />
          </label>
        </div>
        <p className="small muted">{t('comp.signatoryHint')}</p>
      </section>
      <section className="panel">
        <h3>{t('comp.publicSbom')}</h3>
        <label className="check">
          <input type="checkbox" checked={!!c.publicSbom} onChange={(e) => setC({ ...c, publicSbom: e.target.checked })} />
          {t('comp.publicSbomToggle')}
        </label>
        <p className="small notice notice-info">{t('comp.publicSbomExplain')}</p>
      </section>
      {save.isError && <ErrorBox error={save.error} />}
      {save.isSuccess && (
        <p className="notice notice-ok" role="status">
          <Icon name="check" /> {t('comp.saved')}
        </p>
      )}
      <div className="row">
        <button className="btn btn-primary btn-big" disabled={save.isPending}>
          {t('app.save')}
        </button>
      </div>
    </form>
  );
}
