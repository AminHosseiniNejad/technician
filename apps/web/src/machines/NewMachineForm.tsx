import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { MachineInput } from '@technician/api-contract';
import { api } from '../api/client';
import { useT, type MessageKey } from '../i18n';
import { ErrorBox } from '../util/Status';

const FIELDS: { key: keyof MachineInput; label: MessageKey; required?: boolean }[] = [
  { key: 'name', label: 'machines.name', required: true },
  { key: 'site', label: 'machines.site' },
  { key: 'line', label: 'machines.line' },
  { key: 'serial', label: 'machines.serial' },
];

export function NewMachineForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [input, setInput] = useState<MachineInput>({ name: '' });
  const create = useMutation({
    mutationFn: (i: MachineInput) => api.createMachine(i),
    onSuccess: (m) => {
      void qc.invalidateQueries({ queryKey: ['machines'] });
      onDone();
      navigate(`/machines/${m.id}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean: MachineInput = { name: input.name.trim() };
    for (const f of ['site', 'line', 'serial', 'description'] as const) if (input[f]?.trim()) clean[f] = input[f]!.trim();
    create.mutate(clean);
  };
  return (
    <form className="panel form" onSubmit={submit}>
      <h2>{t('machines.new')}</h2>
      <div className="form-grid">
        {FIELDS.map((f) => (
          <label className="field" key={f.key}>
            <span>{t(f.label)}</span>
            <input value={input[f.key] ?? ''} required={f.required} onChange={(e) => setInput({ ...input, [f.key]: e.target.value })} />
          </label>
        ))}
      </div>
      <label className="field">
        <span>{t('machines.description')}</span>
        <textarea rows={2} value={input.description ?? ''} onChange={(e) => setInput({ ...input, description: e.target.value })} />
      </label>
      {create.isError && <ErrorBox error={create.error} />}
      <div className="row">
        <button className="btn btn-primary" disabled={create.isPending}>
          {t('machines.create')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('app.cancel')}
        </button>
      </div>
    </form>
  );
}
