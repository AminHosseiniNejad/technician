import { useQuery } from '@tanstack/react-query';
import { api, type LogbookQuery } from './client';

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
};

export const useMachines = (q: string) => useQuery({ queryKey: qk.machines(q), queryFn: () => api.listMachines(q || undefined) });
export const useMachine = (id: string) => useQuery({ queryKey: qk.machine(id), queryFn: () => api.getMachine(id) });
export const useVersions = (mid: string) => useQuery({ queryKey: qk.versions(mid), queryFn: () => api.listVersions(mid) });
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
