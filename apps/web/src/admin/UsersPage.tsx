import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Role, UserInput, UserWithStatus, WriteLevel } from '@technician/api-contract';
import { api, isMock } from '../api/client';
import { qk, useMachines, useUsers } from '../api/hooks';
import { useUser } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatDate } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

const ROLES: Role[] = ['technician', 'viewer', 'admin'];
const roleKey = (r: Role): MessageKey => (r === 'admin' ? 'nav.role.admin' : r === 'viewer' ? 'nav.role.viewer' : 'nav.role.technician');

export function UsersPage() {
  const { t, locale } = useI18n();
  const users = useUsers();
  const me = useUser();
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('users.title')}</h1>
      </div>
      <NewUserForm />
      <p className="muted small">{t('users.disableHint')}</p>
      {users.isPending ? (
        <Loading />
      ) : users.isError ? (
        <ErrorBox error={users.error} onRetry={() => users.refetch()} />
      ) : users.data.length === 0 ? (
        <Empty>—</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table table-cards">
            <thead>
              <tr>
                <th scope="col">{t('users.displayName')}</th>
                <th scope="col">{t('users.username')}</th>
                <th scope="col">{t('users.role')}</th>
                <th scope="col">{t('users.locale')}</th>
                <th scope="col">{t('users.status')}</th>
                <th scope="col">{t('users.created')}</th>
                <th scope="col">
                  <span className="visually-hidden">{t('users.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.data.map((u) => (
                <UserRow
                  key={u.id}
                  u={u}
                  isMe={u.id === me?.id}
                  editing={editing === u.id}
                  onEdit={() => setEditing(editing === u.id ? null : u.id)}
                  onDone={() => setEditing(null)}
                  created={formatDate(u.createdAt, locale)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function UserRow({ u, isMe, editing, onEdit, onDone, created }: { u: UserWithStatus; isMe: boolean; editing: boolean; onEdit: () => void; onDone: () => void; created: string }) {
  const { t } = useI18n();
  return (
    <>
      <tr className={u.disabled ? 'is-disabled' : undefined}>
        <td data-label={t('users.displayName')}>
          <strong>{u.displayName}</strong>
          {isMe && <span className="muted small"> ({t('users.you')})</span>}
        </td>
        <td data-label={t('users.username')} className="mono">
          {u.username}
        </td>
        <td data-label={t('users.role')}>
          {t(roleKey(u.role))}
          {u.writeLevel && u.writeLevel !== 'none' && (
            <span className="badge badge-warn small" title={t('write.users.badgeHint')}>
              {' '}
              <Icon name="lock" /> {t(`write.level.${u.writeLevel}` as MessageKey)}
            </span>
          )}
        </td>
        <td data-label={t('users.locale')}>{t(u.locale === 'en' ? 'lang.en' : 'lang.sv')}</td>
        <td data-label={t('users.status')}>
          <span className={`badge ${u.disabled ? 'status-disabled' : 'status-active'}`}>{t(u.disabled ? 'users.disabled' : 'users.active')}</span>
        </td>
        <td data-label={t('users.created')}>{created}</td>
        <td>
          <button type="button" className="btn btn-small" aria-expanded={editing} onClick={onEdit}>
            {t('users.edit')}
          </button>
        </td>
      </tr>
      {editing && (
        <tr className="edit-row">
          <td colSpan={7}>
            <EditUser u={u} isMe={isMe} onDone={onDone} />
          </td>
        </tr>
      )}
    </>
  );
}

/** v0.12: the user's right to write values, given by another admin (never to oneself, never to viewers or SSO users). */
function WriteLevelForm({ u, isMe }: { u: UserWithStatus; isMe: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [level, setLevel] = useState<WriteLevel>(u.writeLevel ?? 'none');
  const save = useMutation({
    mutationFn: () => api.setWriteLevel(u.id, level),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.users }),
  });
  const cannot = u.role === 'viewer' ? t('write.users.noViewer') : u.authSource === 'oidc' ? t('write.users.noSso') : isMe ? t('write.users.notSelf') : undefined;
  return (
    <form
      className="form edit-user-pw"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="field">
        <span>{t('write.users.level')}</span>
        <select value={level} onChange={(e) => setLevel(e.target.value as WriteLevel)} disabled={!!cannot && (u.writeLevel ?? 'none') === 'none'}>
          {(['none', 'plant', 'remote'] as const).map((l) => (
            <option key={l} value={l} disabled={!!cannot && l !== 'none'}>
              {t(`write.level.${l}` as MessageKey)}
            </option>
          ))}
        </select>
        <span className="muted small">{cannot ?? t('write.users.hint', { n: u.passkeys ?? 0 })}</span>
      </label>
      {save.isError && <ErrorBox error={save.error} />}
      {save.isSuccess && (
        <p className="notice notice-ok small" role="status">
          {t('write.users.saved')}
        </p>
      )}
      <div>
        <button className="btn" disabled={save.isPending || level === (u.writeLevel ?? 'none')}>
          {t('write.users.save')}
        </button>
      </div>
    </form>
  );
}

function useSaveUser(onSuccess?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<UserInput> }) => api.updateUser(id, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.users });
      onSuccess?.();
    },
  });
}

function EditUser({ u, isMe, onDone }: { u: UserWithStatus; isMe: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(u.displayName);
  const [role, setRole] = useState<Role>(u.role);
  const [loc, setLoc] = useState<'sv' | 'en'>(u.locale);
  const [password, setPassword] = useState('');
  const [sites, setSites] = useState((u.scope?.sites ?? []).join(', '));
  const [machines, setMachines] = useState<string[]>(u.scope?.machines ?? []);
  const sso = u.authSource === 'oidc';
  const save = useSaveUser();
  const pw = useSaveUser(() => setPassword(''));
  const toggle = useSaveUser();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const scope = { sites: sites.split(',').map((x) => x.trim()).filter(Boolean), machines };
    save.mutate({ id: u.id, patch: { displayName: displayName.trim(), ...(sso ? {} : { role }), locale: loc, scope } }, { onSuccess: onDone });
  };
  const submitPw = (e: FormEvent) => {
    e.preventDefault();
    if (password.length >= 8) pw.mutate({ id: u.id, patch: { password } });
  };

  return (
    <div className="edit-user">
      <h2 className="h3">{t('users.editTitle', { name: u.displayName })}</h2>
      <form className="form" onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>{t('users.displayName')}</span>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={100} />
          </label>
          <label className="field">
            <span>{t('users.role')}</span>
            <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={isMe || sso}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(roleKey(r))}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('users.locale')}</span>
            <select value={loc} onChange={(e) => setLoc(e.target.value as 'sv' | 'en')}>
              <option value="sv">{t('lang.sv')}</option>
              <option value="en">{t('lang.en')}</option>
            </select>
          </label>
        </div>
        {role !== 'admin' && <ScopeEditor sites={sites} onSites={setSites} machines={machines} onMachines={setMachines} />}
        {save.isError && <ErrorBox error={save.error} />}
        <div className="row wrap">
          <button className="btn btn-primary" disabled={save.isPending || !displayName.trim()}>
            {t('app.save')}
          </button>
          <button type="button" className="btn" onClick={onDone}>
            {t('app.cancel')}
          </button>
        </div>
      </form>

      {!isMock && <WriteLevelForm u={u} isMe={isMe} />}

      <form className="form edit-user-pw" onSubmit={submitPw}>
        <label className="field">
          <span>{t('users.resetPassword')}</span>
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} />
          <span className="muted small">{t('users.passwordHint')}</span>
        </label>
        {pw.isError && <ErrorBox error={pw.error} />}
        {pw.isSuccess && (
          <p className="notice notice-ok small" role="status">
            {t('users.passwordSet')}
          </p>
        )}
        <div>
          <button className="btn" disabled={pw.isPending || password.length < 8}>
            {t('users.setPassword')}
          </button>
        </div>
      </form>

      {!isMe && (
        <div className="row wrap">
          <button
            type="button"
            className={`btn${u.disabled ? '' : ' btn-danger'}`}
            disabled={toggle.isPending}
            onClick={() => toggle.mutate({ id: u.id, patch: { disabled: !u.disabled } })}
          >
            {t(u.disabled ? 'users.enable' : 'users.disable')}
          </button>
          <span className="muted small">{t('users.disableHint')}</span>
          {toggle.isError && <ErrorBox error={toggle.error} />}
        </div>
      )}
    </div>
  );
}

/** v0.9 R1: limit a user to sites and/or machines; nothing chosen = all machines. */
function ScopeEditor(p: { sites: string; onSites: (v: string) => void; machines: string[]; onMachines: (v: string[]) => void }) {
  const { t } = useI18n();
  const all = useMachines('');
  const toggle = (id: string) => p.onMachines(p.machines.includes(id) ? p.machines.filter((x) => x !== id) : [...p.machines, id]);
  return (
    <fieldset className="scope-editor">
      <legend>{t('users.scope')}</legend>
      <p className="small muted">{t('users.scopeHint')}</p>
      <label className="field">
        <span>{t('users.scopeSites')}</span>
        <input value={p.sites} onChange={(e) => p.onSites(e.target.value)} placeholder="Plant A, Plant B" />
      </label>
      <div className="field">
        <span>{t('users.scopeMachines')}</span>
        <div className="scope-machines">
          {(all.data ?? []).map((m) => (
            <label key={m.id} className="check">
              <input type="checkbox" checked={p.machines.includes(m.id)} onChange={() => toggle(m.id)} /> {m.name}
              {m.site && <span className="small muted"> · {m.site}</span>}
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

function NewUserForm() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('technician');
  const [loc, setLoc] = useState<'sv' | 'en'>('sv');
  const [password, setPassword] = useState('');
  const create = useMutation({
    mutationFn: () => api.createUser({ username: username.trim(), displayName: displayName.trim(), role, locale: loc, password }),
    onSuccess: () => {
      setUsername('');
      setDisplayName('');
      setPassword('');
      void qc.invalidateQueries({ queryKey: qk.users });
    },
  });
  const valid = username.trim() && displayName.trim() && password.length >= 8;
  return (
    <details className="panel upload">
      <summary>{t('users.new')}</summary>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) create.mutate();
        }}
      >
        <div className="form-grid">
          <label className="field">
            <span>{t('users.username')}</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} required autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={40} />
          </label>
          <label className="field">
            <span>{t('users.displayName')}</span>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={100} />
          </label>
          <label className="field">
            <span>{t('users.role')}</span>
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(roleKey(r))}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('users.locale')}</span>
            <select value={loc} onChange={(e) => setLoc(e.target.value as 'sv' | 'en')}>
              <option value="sv">{t('lang.sv')}</option>
              <option value="en">{t('lang.en')}</option>
            </select>
          </label>
          <label className="field">
            <span>{t('users.password')}</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
            <span className="muted small">{t('users.passwordHint')}</span>
          </label>
        </div>
        {create.isError && <ErrorBox error={create.error} />}
        {create.isSuccess && (
          <p className="notice notice-ok" role="status">
            <Icon name="check" /> {t('users.created.ok', { name: create.data.displayName })}
          </p>
        )}
        <div>
          <button className="btn btn-primary" disabled={!valid || create.isPending}>
            {t('users.create')}
          </button>
        </div>
      </form>
    </details>
  );
}
