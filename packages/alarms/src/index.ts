/**
 * @technician/alarms — offline "Why did it stop?" analysis from existing HMI logs.
 * Pure: parses the bytes/strings it is given; no I/O, no clocks, deterministic output.
 */
export { importFile, isOverflowText, stateToEvent, parsePlanned } from './importers.js';
export { buildOccurrences, sortRecords, type PairingStats } from './occurrences.js';
export { buildStates, buildStops, StateTimeline, isTruthy, stopId } from './states.js';
export { analyse, isInfoClass, type AnalyseResult, WINDOW_BEFORE_MS, WINDOW_AFTER_MS, FLOOD_WINDOW_MS, FLOOD_MIN } from './analyse.js';
export { DEFAULT_WEIGHTS, FEATURES, fitWeights, coneLeaves } from './ranking.js';
export { computeKpis } from './kpis.js';
export { backtest, candidateMatches } from './backtest.js';
export { suggestStates, type SuggestTag } from './suggest.js';
export { localToUtc, offsetAt, wallClock, parseTimeString, parseTimeMs, toTimeMs, detectDateOrder, isoWeek } from './time.js';
export { decodeBytes, encodeWindows1252, parseCsv, detectSeparator, hash, normKey, looselyMatches } from './util.js';
export type * from './types.js';
