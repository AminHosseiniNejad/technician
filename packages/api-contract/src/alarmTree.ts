/**
 * v0.16 Alarm service: a configured alarm tree per machine, evaluated by the API on the values the gateway delivers,
 * with an active-alarm table, an acknowledged-alarm table and an alarm log.
 *
 * Read-only towards the PLC, like everything online: acknowledging, shelving or disabling here changes only
 * Technician's own alarm state. It never acknowledges an alarm in the PLC or on the HMI (the PLC's own alarms stay
 * under "PLC alarms and diagnostics").
 *
 * Tree: areas (groups, any depth) hold alarm points. An alarm point watches one PLC tag or DB member (XrefKey) with a
 * condition: a bit (alarm when 1, or when 0) or analog limits (HIHI/LOLO = MAJOR, HI/LO = MINOR, with hysteresis).
 * A bad quality reading is INVALID; no value, no connection, a node the PLC does not have or one left out by the
 * gateway's item budget is UNDEFINED. An area shows the most severe state below it.
 *
 * States (most severe last): OK < MINOR_ACK < MAJOR_ACK < INVALID_ACK < UNDEFINED_ACK < MINOR < MAJOR < INVALID < UNDEFINED.
 * Unacknowledged alarms rank above acknowledged ones, so an area turns red again when something new happens below it.
 *
 * Per alarm point:
 *   latching   true: the alarm stays (unacknowledged) after the value returns to normal, until acknowledged;
 *              false: the alarm clears by itself when the value returns to normal.
 *   delaySec   the condition must hold this long before the alarm is raised (0 = at once).
 *   enabled    false = disabled (shown, never alarms); disabledUntil = shelved until that time, then enabled again.
 *
 * Routes (scope rules of the machine apply; viewers read only):
 * GET    /api/machines/:machineId/alarm-tree                      -> AlarmTree
 * POST   /api/machines/:machineId/alarm-tree/nodes  (admin)       body AlarmNodeInput -> 201 AlarmTreeNode
 * PUT    /api/machines/:machineId/alarm-tree/nodes/:nodeId (admin) body AlarmNodeInput -> AlarmTreeNode
 * DELETE /api/machines/:machineId/alarm-tree/nodes/:nodeId (admin) -> 204 (the whole subtree; its log stays)
 * POST   /api/machines/:machineId/alarm-tree/import (admin)       body AlarmImportInput -> AlarmImportResult
 * POST   /api/machines/:machineId/alarm-tree/ack                  body AlarmAckInput -> AlarmTree
 * POST   /api/machines/:machineId/alarm-tree/unack                body AlarmAckInput -> AlarmTree
 * POST   /api/machines/:machineId/alarm-tree/enable               body AlarmEnableInput -> AlarmTree
 *          enabled: false with `until` (at most 7 days ahead) shelves; without `until` (admin only) disables.
 * GET    /api/machines/:machineId/alarm-tree/log?from&to&nodeId&limit=500 -> AlarmLogEntry[] newest first
 * GET    /api/machines/:machineId/alarm-tree/log.csv?from&to&nodeId     -> text/csv
 * Acknowledging or shelving an area applies to every alarm point below it.
 */

export type AlarmSeverity = 'OK' | 'MINOR' | 'MAJOR' | 'INVALID' | 'UNDEFINED';

/** Alarm severity plus whether it was acknowledged (OK has no acknowledged form). */
export type AlarmState = 'OK' | 'MINOR_ACK' | 'MAJOR_ACK' | 'INVALID_ACK' | 'UNDEFINED_ACK' | 'MINOR' | 'MAJOR' | 'INVALID' | 'UNDEFINED';

export type AlarmCondition =
  /** Bit: alarm when the value equals alarmWhen. */
  | { kind: 'bool'; alarmWhen: boolean; severity: 'MINOR' | 'MAJOR' }
  /** Analog limits; at least one. hysteresis (>= 0) must be left before the limit clears. */
  | { kind: 'limits'; hihi?: number; hi?: number; lo?: number; lolo?: number; hysteresis?: number };

export interface AlarmPointConfig {
  /** XrefKey of the PLC tag or DB member (tag:Name, db:DB.member). */
  key: string;
  condition: AlarmCondition;
  latching: boolean;
  delaySec: number;
  enabled: boolean;
  /** Shelved until (ISO); enabled is false meanwhile. */
  disabledUntil?: string;
}

export interface AlarmNodeInput {
  /** Absent = top level. Must be an area of the same machine. */
  parentId?: string | null;
  kind: 'area' | 'point';
  name: string;
  /** What to do (shown with the alarm), at most 4,000 characters. */
  guidance?: string;
  /** Required for kind 'point'. */
  point?: AlarmPointConfig;
  /** Order among siblings (ascending; default: last). */
  sort?: number;
}

/** The live state of an alarm point (areas: aggregated from below). */
export interface AlarmPointState {
  /** Latched alarm severity and acknowledgement. */
  state: AlarmState;
  /** Severity of the value right now. */
  currentSeverity: AlarmSeverity;
  /** Plain text of the alarm: HIHI_ALARM, HIGH_ALARM, LOW_ALARM, LOLO_ALARM, STATE_ALARM, Bad quality ..., Disconnected ... */
  status: string;
  currentStatus: string;
  /** Value when the alarm was raised (latched), and the value now. */
  value?: boolean | number | string | null;
  currentValue?: boolean | number | string | null;
  /** When the alarm state last changed (PLC time when known). */
  time?: string;
  ackBy?: string;
  ackAt?: string;
  /** The condition holds but the delay has not run out yet. */
  pendingSince?: string;
}

export interface AlarmTreeNode {
  id: string;
  machineId: string;
  parentId: string | null;
  kind: 'area' | 'point';
  name: string;
  /** Names from the top, joined with " / ". */
  path: string;
  guidance?: string;
  sort: number;
  point?: AlarmPointConfig & { label: string };
  /** Points: own state; areas: the most severe state below (OK when empty). */
  state: AlarmState;
  /** Areas: alarm points below in an alarm state, active (unacknowledged) and acknowledged. */
  counts?: { points: number; active: number; acknowledged: number; disabled: number };
  live?: AlarmPointState;
}

export interface AlarmTree {
  machineId: string;
  /** Flat, parents before children, siblings by sort then name. */
  nodes: AlarmTreeNode[];
  /** The machine has an online connection and the gateway is connected. */
  connected: boolean;
  summary: { points: number; active: number; acknowledged: number; disabled: number; state: AlarmState };
  /** When the alarm service last evaluated this machine. */
  evaluatedAt?: string;
}

/** A row of the active or the acknowledged table: an alarm point whose state is not OK. */
export type AlarmTableRow = AlarmTreeNode & { live: AlarmPointState; point: NonNullable<AlarmTreeNode['point']> };

export interface AlarmAckInput {
  nodeIds: string[];
  /** Kept in the alarm log. */
  comment?: string;
}

export interface AlarmEnableInput {
  nodeIds: string[];
  enabled: boolean;
  /** Shelve until (ISO, at most 7 days ahead). Without it, disabling needs an admin. */
  until?: string;
  comment?: string;
}

/** Import alarm points from the program's alarms (Program_Alarm / HMI discrete alarms with a trigger bit). */
export interface AlarmImportInput {
  /** Program version (default: the one the online connection uses, or the latest). */
  versionId?: string;
  /** Area to put them in, created when missing (default "Program alarms"). */
  areaName?: string;
  severity?: 'MINOR' | 'MAJOR';
  latching?: boolean;
}
export interface AlarmImportResult {
  areaId: string;
  added: number;
  /** Already an alarm point (same key and condition) somewhere in the tree. */
  skipped: number;
}

export type AlarmLogKind = 'alarm' | 'clear' | 'ack' | 'unack' | 'enable' | 'disable' | 'shelve' | 'config';

export interface AlarmLogEntry {
  id: number;
  machineId: string;
  nodeId: string | null;
  path: string;
  key?: string;
  kind: AlarmLogKind;
  at: string;
  state?: AlarmState;
  severity?: AlarmSeverity;
  status?: string;
  value?: boolean | number | string | null;
  user?: string;
  comment?: string;
}
