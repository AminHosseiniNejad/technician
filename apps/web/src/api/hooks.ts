import { useQuery } from '@tanstack/react-query';
import { api } from './client';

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
