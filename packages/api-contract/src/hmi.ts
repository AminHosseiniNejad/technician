/**
 * HMI contract (v0.7): WinCC Comfort screens of a program version, display-only, with live values from R3.
 *
 * Source: the export helper (tools/tia-export) exports each HMI device of the TIA project with Openness next to the
 * PLC: "<HMI>/Screens/<folder>/<screen>.xml", "<HMI>/Templates/<name>.xml", "<HMI>/HMI tags/<table>.xml",
 * "<HMI>/Connections/connections.xml" (SimaticML). The parser adds them to the version's ProgramModel.hmi.
 *
 * Read-only guarantee: no route accepts an HMI action; the web app draws buttons and input fields as inert shapes;
 * live values use the existing R3 stream (GET /api/machines/:machineId/live?keys=...) with each item's plcKey.
 */
import type { HmiDevice, HmiGraphicList, HmiItemKind, HmiScreen, HmiTag, HmiTagRole } from '@technician/program-model';

/**
 * GET /api/versions/:versionId/hmi -> HmiDeviceSummary[]   (empty array when the version has no HMI)
 */
export interface HmiDeviceSummary {
  name: string;
  deviceType?: string;
  orderNumber?: string;
  width?: number;
  height?: number;
  startScreen?: string;
  screens: { name: string; number?: number; folder?: string; itemCount: number }[];
  tagCount: number;
  /** HMI tags with a PLC connection whose PLC operand could not be resolved in this version. */
  unresolvedTagCount: number;
}

/**
 * GET /api/versions/:versionId/hmi/:device/screens/:screen -> HmiScreenView   (names URL-encoded)
 */
export interface HmiScreenView {
  device: Pick<HmiDevice, 'name' | 'deviceType' | 'width' | 'height'>;
  screen: HmiScreen;
  /** Template screen drawn underneath, if any. */
  template?: HmiScreen;
  /** Every HMI tag the screen (and template) uses, by HMI tag name. */
  tags: Record<string, Pick<HmiTag, 'name' | 'dataType' | 'connection' | 'plcTag' | 'address' | 'plcKey' | 'comment'>>;
  /** The distinct plcKeys on this screen: pass them to the live stream. */
  liveKeys: string[];
  /**
   * v0.8: every picture the screen and template use (graphic views and the graphic lists of graphic I/O fields),
   * by graphic name. Absent for versions parsed before v0.8.
   */
  pictures?: Record<string, HmiPicture>;
  /** v0.8: graphic lists used by graphic I/O fields on the screen and template, by name. */
  graphicLists?: Record<string, HmiGraphicList>;
}

/**
 * A picture of a screen:
 *   url        GET it (session cookie) for the bytes; immutable, cache freely
 *   notShown   in the export but in a format browsers cannot show (EMF / WMF)
 *   missing    used on the screen but not in the export (export helper before 0.8, or not exportable)
 */
export interface HmiPicture {
  url?: string;
  mime?: string;
  width?: number;
  height?: number;
  notShown?: true;
  missing?: true;
}

/**
 * Where a PLC operand appears on the HMI (tag card, cross-reference):
 * GET /api/versions/:versionId/hmi/usage?key=tag:Motor_Run -> HmiUsage[]
 */
export interface HmiUsage {
  device: string;
  screen: string;
  itemId: string;
  itemName: string;
  itemKind: HmiItemKind;
  hmiTag: string;
  role: HmiTagRole;
  event?: string;
  action?: string;
}
