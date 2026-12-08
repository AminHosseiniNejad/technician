import { useParams } from 'react-router-dom';

/** Base path of the logbook tab in the current route (with or without a version). */
export function useLogbookBase(): string {
  const { machineId = '', versionId } = useParams();
  const m = `/machines/${encodeURIComponent(machineId)}`;
  return versionId ? `${m}/versions/${encodeURIComponent(versionId)}/logbook` : `${m}/logbook`;
}

export const entryPath = (machineId: string, entryId: string) => `/machines/${encodeURIComponent(machineId)}/logbook/${encodeURIComponent(entryId)}`;
