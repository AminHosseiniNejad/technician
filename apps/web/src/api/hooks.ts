import { useQuery } from '@tanstack/react-query';
import { api, type AlarmLogQuery, type ArchiveQuery, type EventQuery, type LogbookQuery, type OccurrenceQuery, type SampleQuery } from './client';

/** Query keys and hooks, one per GET route. */
export const qk = {
  me: ['me'] as const,
  machines: (q: string) => ['machines', q] as const,
  machine: (id: string) => ['machine', id] as const,
  versions: (mid: string) => ['versions', mid] as const,
  version: (vid: string) => ['version', vid] as const,
  blocks: (vid: string) => ['blocks', vid] as const,
  block: (vid: string, bid: string) => ['block', vid, bid] as const,
  hardware: (vid: string) => ['hardware', vid] as const,
  search: (vid: string, q: string) => ['search', vid, q] as const,
  resolve: (vid: string, raw: string, bid?: string) => ['resolve', vid, raw, bid ?? ''] as const,
  xref: (vid: string, key: string) => ['xref', vid, key] as const,
  calltree: (vid: string) => ['calltree', vid] as const,
  unresolved: (vid: string) => ['unresolved', vid] as const,
  diff: (vid: string, other: string) => ['diff', vid, other] as const,
  blockDiff: (vid: string, other: string, bid: string) => ['blockDiff', vid, other, bid] as const,
  documents: (mid: string) => ['documents', mid] as const,
  publicMachine: (slug: string) => ['public', slug] as const,
  users: ['users'] as const,
  /** Prefix of every logbook query: invalidate this after a save or sync. */
  logbook: ['logbook'] as const,
  logbookList: (mid: string, q: LogbookQuery) => ['logbook', 'list', mid, q] as const,
  logbookOpen: ['logbook', 'open'] as const,
  entry: (id: string) => ['logbook', 'entry', id] as const,
  revisions: (id: string) => ['logbook', 'revisions', id] as const,
  linkCounts: (vid: string) => ['logbook', 'links', vid] as const,
  audit: ['audit'] as const,
  /** Prefix of every lifecycle query (installed base, per machine, feed). */
  lifecycle: ['lifecycle'] as const,
  lifecycleAll: ['lifecycle', 'all'] as const,
  lifecycleMachine: (mid: string) => ['lifecycle', 'machine', mid] as const,
  feed: ['lifecycle', 'feed'] as const,
  io: (vid: string) => ['io', vid] as const,
  loopChecks: (mid: string) => ['loopChecks', mid] as const,
  loopCheck: (id: string) => ['loopCheck', id] as const,
  loopPointHistory: (id: string, key: string) => ['loopCheck', id, 'history', key] as const,
  compliance: (mid: string) => ['compliance', mid] as const,
  blockText: (vid: string, bid: string) => ['blockText', vid, bid] as const,
  cone: (vid: string, key: string, depth: number) => ['cone', vid, key, depth] as const,
  tagCard: (vid: string, key: string) => ['tagCard', vid, key] as const,
  alarmDatasets: (mid: string) => ['alarmDatasets', mid] as const,
  /** Prefix of every query of one dataset: invalidate after upload, states, analyse, labels. */
  alarmDataset: (id: string) => ['alarmDataset', id] as const,
  stateSuggestions: (id: string) => ['alarmDataset', id, 'suggestions'] as const,
  occurrences: (id: string, q: OccurrenceQuery) => ['alarmDataset', id, 'occurrences', q] as const,
  episodes: (id: string) => ['alarmDataset', id, 'episodes'] as const,
  stops: (id: string) => ['alarmDataset', id, 'stops'] as const,
  kpis: (id: string) => ['alarmDataset', id, 'kpis'] as const,
  backtest: (id: string) => ['alarmDataset', id, 'backtest'] as const,
  /** Prefix of every R3 query of one machine. */
  online: (mid: string) => ['online', mid] as const,
  onlineConfig: (mid: string) => ['online', mid, 'config'] as const,
  nodes: (mid: string) => ['online', mid, 'nodes'] as const,
  watchTables: (mid: string) => ['online', mid, 'watch'] as const,
  trends: (mid: string) => ['online', mid, 'trends'] as const,
  samples: (mid: string, q: SampleQuery) => ['online', mid, 'samples', q] as const,
  plcEvents: (mid: string, q: EventQuery) => ['online', mid, 'events', q] as const,
  deviceTree: (mid: string) => ['online', mid, 'devices'] as const,
  alarmTree: (mid: string) => ['online', mid, 'alarm-tree'] as const,
  alarmLog: (mid: string, q: AlarmLogQuery) => ['online', mid, 'alarm-log', q] as const,
  archive: (mid: string) => ['online', mid, 'archive'] as const,
  archiveData: (mid: string, q: ArchiveQuery) => ['online', mid, 'archive', 'data', q] as const,
  tags: (vid: string) => ['tags', vid] as const,
  alarmCards: (vid: string) => ['alarmCards', vid] as const,
  /** Under the logbook prefix: a synced logbook save can change it. */
  programStatus: (mid: string) => ['logbook', 'program-status', mid] as const,
  uploadTokens: (mid: string) => ['uploadTokens', mid] as const,
  hmiDevices: (vid: string) => ['hmi', vid] as const,
  hmiScreen: (vid: string, device: string, screen: string) => ['hmi', vid, 'screen', device, screen] as const,
  hmiUsage: (vid: string, key: string) => ['hmi', vid, 'usage', key] as const,
};

/**
 * Versions and program status can change outside this browser (the export helper uploads from PowerShell on the
 * engineering PC; the gateway reports drift). These queries refetch when the user returns to the tab, unlike the
 * app default, so a banner never outlives the upload that resolved it.
 */
const FRESH_ON_RETURN = { refetchOnWindowFocus: 'always' as const };

export const useMachines = (q: string, retired?: 'include' | 'only') =>
  useQuery({ queryKey: [...qk.machines(q), retired ?? 'active'], queryFn: () => api.listMachines(q || undefined, retired), ...FRESH_ON_RETURN });
export const useMachine = (id: string) => useQuery({ queryKey: qk.machine(id), queryFn: () => api.getMachine(id), ...FRESH_ON_RETURN });
export const useVersions = (mid: string) => useQuery({ queryKey: qk.versions(mid), queryFn: () => api.listVersions(mid), ...FRESH_ON_RETURN });
export const useVersion = (vid: string, enabled = true) => useQuery({ queryKey: qk.version(vid), queryFn: () => api.getVersion(vid), enabled });
export const useBlocks = (vid: string) => useQuery({ queryKey: qk.blocks(vid), queryFn: () => api.listBlocks(vid) });
export const useBlock = (vid: string, bid: string | undefined) =>
  useQuery({ queryKey: qk.block(vid, bid ?? ''), queryFn: () => api.getBlock(vid, bid!), enabled: !!bid });
export const useHardware = (vid: string) => useQuery({ queryKey: qk.hardware(vid), queryFn: () => api.listHardware(vid) });
export const useSearch = (vid: string, q: string) =>
  useQuery({ queryKey: qk.search(vid, q), queryFn: () => api.search(vid, q), enabled: q.trim().length >= 2 });
export const useCallTree = (vid: string) => useQuery({ queryKey: qk.calltree(vid), queryFn: () => api.callTree(vid) });
export const useUnresolved = (vid: string) => useQuery({ queryKey: qk.unresolved(vid), queryFn: () => api.unresolved(vid) });
export const useDiff = (vid: string, other: string) =>
  useQuery({ queryKey: qk.diff(vid, other), queryFn: () => api.diff(vid, other), enabled: !!vid && !!other && vid !== other });
export const useBlockDiff = (vid: string, other: string, bid: string | undefined) =>
  useQuery({ queryKey: qk.blockDiff(vid, other, bid ?? ''), queryFn: () => api.blockDiff(vid, other, bid!), enabled: !!bid && !!other });
export const useDocuments = (mid: string) => useQuery({ queryKey: qk.documents(mid), queryFn: () => api.listDocuments(mid) });

export const useUsers = (enabled = true) => useQuery({ queryKey: qk.users, queryFn: () => api.listUsers(), enabled });
export const useLogbook = (mid: string, q: LogbookQuery, enabled = true) =>
  useQuery({ queryKey: qk.logbookList(mid, q), queryFn: () => api.listLogbook(mid, q), enabled: enabled && !!mid });
export const useOpenEntries = () => useQuery({ queryKey: qk.logbookOpen, queryFn: () => api.listOpenEntries() });
export const useEntry = (id: string) => useQuery({ queryKey: qk.entry(id), queryFn: () => api.getEntry(id), enabled: !!id });
export const useRevisions = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.revisions(id), queryFn: () => api.entryRevisions(id), enabled: enabled && !!id });
export const useLinkCounts = (vid: string) =>
  useQuery({ queryKey: qk.linkCounts(vid), queryFn: () => api.logbookLinkCounts(vid), enabled: !!vid, staleTime: 60_000 });

export const useLifecycle = () => useQuery({ queryKey: qk.lifecycleAll, queryFn: () => api.lifecycle() });
export const useMachineLifecycle = (mid: string) =>
  useQuery({ queryKey: qk.lifecycleMachine(mid), queryFn: () => api.machineLifecycle(mid), enabled: !!mid });
export const useFeedStatus = () => useQuery({ queryKey: qk.feed, queryFn: () => api.feedStatus() });
export const useIoList = (vid: string) => useQuery({ queryKey: qk.io(vid), queryFn: () => api.ioList(vid), enabled: !!vid });
export const useLoopChecks = (mid: string) => useQuery({ queryKey: qk.loopChecks(mid), queryFn: () => api.listLoopChecks(mid), enabled: !!mid });
export const useLoopCheck = (id: string) => useQuery({ queryKey: qk.loopCheck(id), queryFn: () => api.getLoopCheck(id), enabled: !!id });
export const useCompliance = (mid: string) => useQuery({ queryKey: qk.compliance(mid), queryFn: () => api.getCompliance(mid), enabled: !!mid });
export const useLoopPointHistory = (id: string, key: string) =>
  useQuery({ queryKey: qk.loopPointHistory(id, key), queryFn: () => api.loopPointHistory(id, key), enabled: !!id && !!key });

// ---------------------------------------------------------------- R2

export const useBlockText = (vid: string, bid: string, enabled = true) =>
  useQuery({ queryKey: qk.blockText(vid, bid), queryFn: () => api.blockText(vid, bid), enabled: enabled && !!vid && !!bid, staleTime: 5 * 60_000 });
export const useCone = (vid: string, key: string | undefined, depth = 4) =>
  useQuery({ queryKey: qk.cone(vid, key ?? '', depth), queryFn: () => api.cone(vid, key!, depth), enabled: !!vid && !!key });
export const useTagCard = (vid: string, key: string | undefined) =>
  useQuery({ queryKey: qk.tagCard(vid, key ?? ''), queryFn: () => api.tagCard(vid, key!), enabled: !!vid && !!key });
export const useAlarmDatasets = (mid: string) =>
  useQuery({ queryKey: qk.alarmDatasets(mid), queryFn: () => api.listAlarmDatasets(mid), enabled: !!mid });
export const useAlarmDataset = (id: string | undefined) =>
  useQuery({ queryKey: qk.alarmDataset(id ?? ''), queryFn: () => api.getAlarmDataset(id!), enabled: !!id });
export const useStateSuggestions = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.stateSuggestions(id), queryFn: () => api.stateSuggestions(id), enabled: enabled && !!id });
export const useOccurrences = (id: string, q: OccurrenceQuery, enabled = true) =>
  useQuery({ queryKey: qk.occurrences(id, q), queryFn: () => api.occurrences(id, q), enabled: enabled && !!id, placeholderData: (prev) => prev });
export const useEpisodes = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.episodes(id), queryFn: () => api.episodes(id), enabled: enabled && !!id });
export const useStops = (id: string, enabled = true) => useQuery({ queryKey: qk.stops(id), queryFn: () => api.stops(id), enabled: enabled && !!id });
export const useAlarmKpis = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.kpis(id), queryFn: () => api.alarmKpis(id), enabled: enabled && !!id });
export const useBacktest = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.backtest(id), queryFn: () => api.backtest(id), enabled: enabled && !!id });

// ---------------------------------------------------------------- R3 (read-only online)

/** Online connection of a machine (null: none configured). Polled so the status stays current. */
export const useOnlineConfig = (mid: string, enabled = true) =>
  useQuery({ queryKey: qk.onlineConfig(mid), queryFn: () => api.getOnlineConfig(mid), enabled: enabled && !!mid, refetchInterval: 15_000 });
export const useNodeMappings = (mid: string, enabled = true) =>
  useQuery({ queryKey: qk.nodes(mid), queryFn: () => api.nodeMappings(mid), enabled: enabled && !!mid, staleTime: 60_000 });
export const useWatchTables = (mid: string) => useQuery({ queryKey: qk.watchTables(mid), queryFn: () => api.listWatchTables(mid), enabled: !!mid });
export const useTrends = (mid: string) => useQuery({ queryKey: qk.trends(mid), queryFn: () => api.listTrends(mid), enabled: !!mid });
export const useSamples = (mid: string, q: SampleQuery, opts: { enabled?: boolean; refetchMs?: number } = {}) =>
  useQuery({
    queryKey: qk.samples(mid, q),
    queryFn: () => api.samples(mid, q),
    enabled: (opts.enabled ?? true) && !!mid && q.keys.length > 0,
    refetchInterval: opts.refetchMs,
    placeholderData: (prev) => prev,
  });
export const usePlcEvents = (mid: string, q: EventQuery, refetchMs?: number) =>
  useQuery({ queryKey: qk.plcEvents(mid, q), queryFn: () => api.plcEvents(mid, q), enabled: !!mid, refetchInterval: refetchMs, placeholderData: (prev) => prev });
export const useDeviceTree = (mid: string) =>
  useQuery({ queryKey: qk.deviceTree(mid), queryFn: () => api.deviceTree(mid), enabled: !!mid, refetchInterval: 10_000 });
// v0.16 alarm tree (polled: the API evaluates every 2 s) and archiver
export const useAlarmTree = (mid: string, refetchMs = 2000) =>
  useQuery({ queryKey: qk.alarmTree(mid), queryFn: () => api.alarmTree(mid), enabled: !!mid, refetchInterval: refetchMs, placeholderData: (prev) => prev });
export const useAlarmLog = (mid: string, q: AlarmLogQuery, enabled = true) =>
  useQuery({ queryKey: qk.alarmLog(mid, q), queryFn: () => api.alarmLog(mid, q), enabled: enabled && !!mid, refetchInterval: 10_000, placeholderData: (prev) => prev });
export const useArchive = (mid: string) => useQuery({ queryKey: qk.archive(mid), queryFn: () => api.archiveOverview(mid), enabled: !!mid, refetchInterval: 15_000 });
export const useArchiveData = (mid: string, q: ArchiveQuery, refetchMs?: number) =>
  useQuery({
    queryKey: qk.archiveData(mid, q),
    queryFn: () => api.archiveData(mid, q),
    enabled: !!mid && q.keys.length > 0,
    refetchInterval: refetchMs,
    placeholderData: (prev) => prev,
  });
export const useTags = (vid: string) => useQuery({ queryKey: qk.tags(vid), queryFn: () => api.listTags(vid), enabled: !!vid, staleTime: 5 * 60_000 });
export const useAlarmCards = (vid: string, enabled = true) =>
  useQuery({ queryKey: qk.alarmCards(vid), queryFn: () => api.alarmCards(vid), enabled: enabled && !!vid, staleTime: 5 * 60_000 });

// ---------------------------------------------------------------- v0.6 program sync

export const useProgramStatus = (mid: string, enabled = true) =>
  useQuery({ queryKey: qk.programStatus(mid), queryFn: () => api.getProgramStatus(mid), enabled: enabled && !!mid, refetchInterval: 30_000, ...FRESH_ON_RETURN });
export const useUploadTokens = (mid: string, enabled = true) =>
  useQuery({ queryKey: qk.uploadTokens(mid), queryFn: () => api.listUploadTokens(mid), enabled: enabled && !!mid });

// ---------------------------------------------------------------- v0.7 HMI screens (display only)

export const useHmiDevices = (vid: string) =>
  useQuery({ queryKey: qk.hmiDevices(vid), queryFn: () => api.hmiDevices(vid), enabled: !!vid, staleTime: 5 * 60_000 });
export const useHmiScreen = (vid: string, device: string | undefined, screen: string | undefined) =>
  useQuery({
    queryKey: qk.hmiScreen(vid, device ?? '', screen ?? ''),
    queryFn: () => api.hmiScreen(vid, device!, screen!),
    enabled: !!vid && !!device && !!screen,
    staleTime: 5 * 60_000,
  });
export const useHmiUsage = (vid: string, key: string | undefined) =>
  useQuery({ queryKey: qk.hmiUsage(vid, key ?? ''), queryFn: () => api.hmiUsage(vid, key!), enabled: !!vid && !!key, staleTime: 5 * 60_000 });
