import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useBlock, useBlocks, useBlockText, useLinkCounts, useLogbook } from '../api/hooks';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { blockLink, matchesFilter, networkCounts, networkLink } from '../logbook/links';
import { useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { LangBadge } from './Badges';
import { parseTargetHash, useCode } from './CodeContext';
import { InterfaceTable } from './InterfaceTable';
import { NetworkView } from './NetworkView';
import { LiveContext, useLiveRaw, useRegisterLiveKeys, type LiveCtx } from '../online/LiveContext';
import { blockLiveKeys, INSTANCE_SECTIONS, instanceKey, instancesOf } from './onlineKeys';

export function BlockView({ blockId }: { blockId: string }) {
  const t = useT();
  const { machineId, versionId, openOperand, openKey, blockHref } = useCode();
  const block = useBlock(versionId, blockId);
  const openForm = useOpenEntryForm();
  const counts = useLinkCounts(versionId);
  const blockCount = counts.data?.[blockId] ?? 0;
  // Per-network counts: the count route is per block, and `linked=` may match refs exactly
  // (FB10 but not FB10#3), so filter the machine's recent entries here instead.
  const recent = useLogbook(machineId, { limit: 500 }, blockCount > 0);
  const netCounts = networkCounts((recent.data ?? []).filter((e) => matchesFilter(e, { linked: blockId })), blockId);
  const logHref = (ref: string, label: string) =>
    `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/logbook?linked=${encodeURIComponent(ref)}&label=${encodeURIComponent(label)}`;
  // Online mode subscribes only to what this block shows: its networks' operands, a data block's members, and an
  // FB's own members in the chosen instance DB (like TIA Portal's "monitor with instance").
  const liveRaw = useLiveRaw();
  const blocks = useBlocks(versionId);
  const instances = useMemo(() => (block.data?.kind === 'FB' && blocks.data ? instancesOf(block.data, blocks.data) : []), [block.data, blocks.data]);
  const [chosenInstance, setInstance] = useState<string>();
  const instanceDb = chosenInstance && instances.includes(chosenInstance) ? chosenInstance : instances[0];
  const live = useMemo(
    () => (block.data && liveRaw?.lookup ? blockLiveKeys(block.data, liveRaw.lookup, instanceDb) : { keys: [], total: 0 }),
    [block.data, liveRaw?.lookup, instanceDb],
  );
  useRegisterLiveKeys('block', live.keys);
  const subscribed = useMemo(() => new Set(live.keys), [live.keys]);
  // the networks of an FB read its own members from the instance DB
  const blockLive = useMemo<LiveCtx | null>(
    () =>
      liveRaw && block.data && instanceDb
        ? { ...liveRaw, keyOf: (op, bid) => (bid === block.data!.id ? instanceKey(liveRaw.keyOf(op, bid), block.data!, instanceDb) : liveRaw.keyOf(op, bid)) }
        : liveRaw,
    [liveRaw, block.data, instanceDb],
  );
  const { hash } = useLocation();
  const target = parseTargetHash(hash);
  // 'Som text' per network (set of Network.index); fetched once per block when first used.
  const [textOn, setTextOn] = useState<Set<number>>(() => new Set());
  const text = useBlockText(versionId, blockId, textOn.size > 0);
  const toggleText = (n: number) =>
    setTextOn((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  // Deep link / xref jump: scroll the target network (or line) into view.
  useEffect(() => {
    if (!block.data || !target) return;
    const el =
      (target.line && document.getElementById(`n${target.network}-l${target.line}`)) || document.getElementById(`n${target.network}`);
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'smooth', block: target.line ? 'center' : 'start' });
      document.getElementById(`n${target.network}`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [block.data, hash]); // eslint-disable-line react-hooks/exhaustive-deps

  if (block.isPending) return <Loading />;
  if (block.isError) return <ErrorBox error={block.error} onRetry={() => block.refetch()} />;
  const b = block.data;
  const isData = b.kind === 'DB' || b.kind === 'UDT';
  // Member names open their cross-reference: DB members everywhere they are used, UDT elements through every
  // member declared with the type, block interface members inside the block.
  const onMember = (path: string) =>
    b.kind === 'DB'
      ? openKey(`db:${b.name}.${path}`, `"${b.name}".${path}`)
      : b.kind === 'UDT'
        ? openKey(`udt:${b.name}.${path}`, `"${b.name}".${path}`)
        : openKey(`local:${b.id}.${path}`, `#${path}`);
  const instanceTarget = b.instanceOf && /^(FB|SFB)\d+$/.test(b.instanceOf) ? b.instanceOf : undefined;

  return (
    <article className="block-view" aria-labelledby="block-title">
      <header className="block-head">
        <h2 id="block-title">
          <span className="mono block-id">{b.number !== undefined ? `${b.kind}${b.number}` : b.kind}</span> {b.name}
          <LangBadge lang={b.language} />
        </h2>
        {b.title && <p className="block-title">{b.title}</p>}
        <div className="block-log row wrap">
          {b.kind !== 'UDT' && (
            <button type="button" className="btn btn-small" onClick={() => openKey(`block:${b.id}`, `${b.id} ${b.name}`)}>
              <Icon name="link" /> {t('code.blockXref')}
            </button>
          )}
          <button type="button" className="btn btn-small" onClick={() => openForm({ machineId, versionId, links: [blockLink(b, versionId)] })}>
            <Icon name="book" /> {t('log.addToLog')}
          </button>
          {!isData && !b.protected && b.networks.length > 0 && (
            <button
              type="button"
              className="btn btn-small"
              aria-pressed={textOn.size === b.networks.length}
              onClick={() => setTextOn(textOn.size === b.networks.length ? new Set() : new Set(b.networks.map((n) => n.index)))}
            >
              {textOn.size === b.networks.length ? t('text.allDiagram') : t('text.allText')}
            </button>
          )}
          {blockCount > 0 && (
            <Link className="badge badge-log" to={logHref(b.id, blockLink(b, versionId).label)}>
              <Icon name="book" /> {t('log.count', { n: blockCount })}
            </Link>
          )}
        </div>
        <p className="muted small">
          {[b.author && `${t('code.author')}: ${b.author}`, b.version && `${t('code.blockVersion')}: ${b.version}`, b.family && `${t('code.family')}: ${b.family}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {b.instanceOf && (
          <p className="small">
            {instanceTarget ? (
              <Link to={blockHref(instanceTarget)}>{t('code.instanceOf', { name: b.instanceOf })}</Link>
            ) : (
              t('code.instanceOf', { name: b.instanceOf })
            )}
          </p>
        )}
        {b.comment && <p className="block-comment">{b.comment}</p>}
        {b.protected && (
          <p className="notice notice-info">
            <Icon name="lock" /> <strong>{t('code.protected')}.</strong> {t('code.protectedNote')}
          </p>
        )}
        {b.safety && (
          <p className="notice notice-safety">
            <span className="badge badge-safety">F</span> <strong>{t('code.safety')}.</strong> {t('code.safetyNote')}
          </p>
        )}
      </header>
      {liveRaw?.on && b.kind === 'FB' && instances.length > 0 && (
        <label className="field field-inline">
          <span>{t('online.instance')}</span>
          <select value={instanceDb} onChange={(e) => setInstance(e.target.value)}>
            {instances.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
      )}
      {liveRaw?.on && b.kind === 'FB' && instances.length === 0 && <p className="small muted">{t('online.noInstance')}</p>}
      {liveRaw?.on && live.total > live.keys.length && (
        <p className="small muted">{t('online.dbCapped', { n: live.keys.length, total: live.total })}</p>
      )}
      {b.interface.length > 0 && (
        <LiveContext.Provider value={blockLive}>
          <InterfaceTable
            sections={b.interface}
            defaultOpen={isData || b.protected || (!!liveRaw?.on && (b.kind === 'DB' || !!instanceDb))}
            onMember={onMember}
            liveKeyOf={
              // FC/OB temps and FBs without an instance DB have no memory to read
              b.kind === 'DB' || instanceDb
                ? (path, section) => {
                    const p = path.replace(/\[[^\]]*\]/g, '');
                    const k = b.kind === 'DB' ? `db:${b.name}.${p}` : INSTANCE_SECTIONS.has(section) ? `db:${instanceDb}.${p}` : undefined;
                    return k && subscribed.has(k) ? k : undefined;
                  }
                : undefined
            }
          />
        </LiveContext.Provider>
      )}
      {!isData && !b.protected && (
        <LiveContext.Provider value={blockLive}>
        <div className="networks">
          {b.networks.length === 0 && <p className="muted">{t('code.noNetworks')}</p>}
          {b.networks.map((n) => (
            <NetworkView
              key={n.index}
              network={n}
              blockId={b.id}
              isTarget={target?.network === n.index}
              targetLine={target?.line}
              targetPart={target?.part}
              onOperand={(raw) => openOperand(raw, b.id)}
              onLog={() => openForm({ machineId, versionId, links: [networkLink(b, n.index, versionId, n.title)] })}
              logCount={netCounts.get(n.index) ?? 0}
              logHref={logHref(`${b.id}#${n.index}`, networkLink(b, n.index, versionId).label)}
              asText={textOn.has(n.index)}
              onToggleText={() => toggleText(n.index)}
              text={text.data?.find((x) => x.network === n.index)}
              textState={text.isPending ? 'loading' : text.isError ? 'error' : 'ready'}
            />
          ))}
        </div>
        </LiveContext.Provider>
      )}
    </article>
  );
}
