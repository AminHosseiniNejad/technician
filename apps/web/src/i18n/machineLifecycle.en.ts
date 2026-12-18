import type { machineLifecycleSv } from './machineLifecycle.sv';

/** v0.17 strings (English): retiring machines and deleting machines with an export and a grace period. */
export const machineLifecycleEn: Record<keyof typeof machineLifecycleSv, string> = {
  'mlife.button': 'Retire or delete',
  'mlife.title': 'Retire or delete {name}',
  'mlife.choose': 'What do you want to do?',
  'mlife.retire.option': 'Retire (recommended)',
  'mlife.retire.optionHelp':
    'The machine is hidden from the machine list and becomes read-only. Its online connection and automations are switched off. Logbook, maintenance annexes and documents stay and can be read. Can be undone.',
  'mlife.delete.option': 'Delete for good, with everything recorded',
  'mlife.delete.optionHelp':
    'Everything about the machine is deleted, including {logbook} logbook entries, {annexes} maintenance annexes and {writes} written values. First you download an export of all of it and save it.',
  'mlife.retire.reason': 'Reason (optional)',
  'mlife.retire.confirm': 'Retire',
  'mlife.delete.step1': '1. Download the export',
  'mlife.delete.step1Help':
    'A zip file with the machine, program versions, documents, the logbook (every revision and photo), maintenance annexes, written values, loop checks, the alarm log and audit events. manifest.json has the SHA-256 of every file.',
  'mlife.delete.download': 'Download export',
  'mlife.delete.downloading': 'Preparing the export …',
  'mlife.delete.downloaded': 'Downloaded: {file} ({size})',
  'mlife.delete.checksum': 'SHA-256: {sha}',
  'mlife.delete.saved': 'I have saved the export where it is kept (not only in the Downloads folder).',
  'mlife.delete.step2': '2. Confirm',
  'mlife.delete.reason': 'Reason (10 characters at least, kept for good)',
  'mlife.delete.typeName': 'Type the machine’s name: {name}',
  'mlife.delete.grace':
    'The machine is retired now and deleted for good in {days} days ({date}). Until then an admin can cancel the deletion. Afterwards only a record remains of what was deleted, by whom, why, and the export’s checksum.',
  'mlife.delete.confirm': 'Delete in {days} days',
  'mlife.pending.title': 'Deletion scheduled',
  'mlife.pending.text': '{name} asked for the deletion on {requested}. The machine is deleted for good on {due}.',
  'mlife.pending.reason': 'Reason: {reason}',
  'mlife.pending.cancel': 'Cancel the deletion',
  'mlife.reinstate': 'Reinstate the machine',
  'mlife.retired.banner': 'Retired on {date} by {name}. The machine is read-only: its records can be read but not changed.',
  'mlife.retired.reason': 'Reason: {reason}',
  'mlife.retired.badge': 'Retired',
  'mlife.deletion.badge': 'Deleted on {date}',
  'mlife.deletion.banner': 'Deleted for good on {date} (asked by {name}).',
  'mlife.list.showRetired': 'Show retired machines',
  'mlife.deleted.title': 'Deleted machines',
  'mlife.deleted.empty': 'No machines have been deleted.',
  'mlife.deleted.when': 'Deleted',
  'mlife.deleted.by': 'Asked by',
  'mlife.deleted.reason': 'Reason',
  'mlife.deleted.export': 'Export SHA-256',
  'mlife.deleted.counts': 'Deleted',
};
