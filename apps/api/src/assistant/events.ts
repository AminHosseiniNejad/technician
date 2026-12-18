/** Raised PLC alarms from the gateway sync, for automations with a plc-alarm trigger. In-process only. */
import { EventEmitter } from 'node:events';

export interface RaisedAlarm {
  machineId: string;
  seq: number;
  id: string;
  text: string;
  severity?: number;
  sourceTime: string;
}

export const plcAlarms = new EventEmitter();
plcAlarms.setMaxListeners(50);
