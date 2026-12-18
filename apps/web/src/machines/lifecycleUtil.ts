/** v0.17 deleting machines: the checks the dialog makes before the request may be sent (the server checks again). */
export const MIN_REASON = 10;

/** Whether the deletion request may be sent: the typed name matches, a reason is given, and the export is saved. */
export function canAskDeletion(s: { exportRequired: boolean; exportSha?: string; saved: boolean; reason: string; typed: string; name: string }): boolean {
  if (s.typed.trim() !== s.name.trim()) return false;
  if (s.reason.trim().length < MIN_REASON) return false;
  if (s.exportRequired && (!s.exportSha || !/^[a-f0-9]{64}$/.test(s.exportSha) || !s.saved)) return false;
  return true;
}
