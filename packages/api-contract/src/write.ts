/**
 * v0.12 Writing values, under exclusive conditions. Every write passes these layers (after the Osprey safety gate:
 * permission, limits, human approval, connector, hardware), and fails closed at the first one that says no:
 *
 *  1. Permission   the user's write level (plant / remote, set by another admin); remote only for allow-list entries
 *                  marked remote-allowed; the request comes from the plant network or not (server configuration).
 *  2. Identity     password and a passkey / security key (WebAuthn, user verification) for this one action.
 *  3. Limits       only allow-listed values (never fail-safe data), within min / max and the largest single step.
 *  4. Four eyes    a second person with the write right approves, again with password and passkey.
 *  5. Connector    the gateway's separate writer: switched on locally on the gateway PC, its own PLC user with
 *                  write rights only to the allow-listed values; it checks the allow-list and the limits again.
 *  6. Hardware     the PLC's enable bit, read just before writing (the PLC program has the last word), the
 *                  machine's own interlocks, and a read-back of the written value.
 *
 * The AI assistant can never request or approve a write.
 */

/** none: no write right; plant: from the plant network; remote: also from outside it (remote-allowed values only). */
export type WriteLevel = 'none' | 'plant' | 'remote';
export type WriteOrigin = 'plant' | 'remote';
export type WriteStatus = 'pending' | 'approved' | 'sent' | 'done' | 'failed' | 'rejected' | 'expired' | 'cancelled';
export type WriteValue = number | boolean;

/** A registered passkey or security key. GET /api/auth/passkeys */
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** One value that may be written. */
export interface WriteAllowEntry {
  id: string;
  /** XrefKey: tag:Name or db:DB.member */
  key: string;
  label: string;
  /** Bool, Int, DInt, Real, ... (from the program) */
  datatype: string;
  min?: number;
  max?: number;
  /** Largest change in one write (absolute), compared with the current live value. */
  maxStep?: number;
  remoteAllowed: boolean;
  /** The value that shows the effect (readback), when it is another one. */
  readbackKey?: string;
}

export interface WriteAllowInput {
  key: string;
  label?: string;
  min?: number;
  max?: number;
  maxStep?: number;
  remoteAllowed?: boolean;
  readbackKey?: string;
}

/** GET /api/machines/:id/write -> the machine's write setup and what the current user may do. */
export interface WriteOverview {
  enabled: boolean;
  /** Live key of the PLC-side enable bit (a Bool the PLC program sets when on-site staff allow remote writes). */
  enableKey?: string;
  /** Last value of the enable bit (undefined: unknown). */
  enableValue?: boolean;
  /** The gateway reports a connected PLC and the protocol supports writing (OPC UA). */
  gatewayReady: boolean;
  allow: WriteAllowEntry[];
  me: {
    level: WriteLevel;
    origin: WriteOrigin;
    passkeys: number;
    /** Empty when the user may request here; else why not. */
    blockers: string[];
  };
  changedAt?: string;
  changedBy?: string;
}

/** PUT /api/machines/:id/write (admin) */
export interface WriteSettingsInput {
  enabled: boolean;
  enableKey?: string;
}

/** Proof for one action: the password and a WebAuthn assertion over the challenge issued for exactly this action. */
export interface StepUp {
  password: string;
  /** AuthenticationResponseJSON from @simplewebauthn/browser startAuthentication() */
  assertion: unknown;
}

/** The action a challenge is issued for (POST /api/write/challenge); the step-up only proves this one action. */
export type WriteAction =
  | { kind: 'request'; machineId: string; key: string; value: WriteValue }
  | { kind: 'approve'; requestId: string }
  | { kind: 'reject'; requestId: string }
  | { kind: 'settings'; machineId: string };

/** POST /api/machines/:id/write/requests */
export interface WriteRequestInput {
  key: string;
  value: WriteValue;
  reason: string;
  stepUp: StepUp;
}

/** POST /api/write/requests/:id/approve | reject */
export interface WriteDecisionInput {
  note?: string;
  stepUp: StepUp;
}

export interface WriteRequest {
  id: string;
  machineId: string;
  key: string;
  label: string;
  datatype: string;
  oldValue?: WriteValue | null;
  newValue: WriteValue;
  reason: string;
  status: WriteStatus;
  requestedBy: string;
  requestedById?: string;
  requestedFrom: WriteOrigin;
  requestedAt: string;
  decidedBy?: string;
  decidedFrom?: WriteOrigin;
  decidedAt?: string;
  decisionNote?: string;
  expiresAt: string;
  /** From the gateway: value read before and after, or why it did not write. */
  result?: WriteResult;
  doneAt?: string;
}

// ---------------------------------------------------------------- gateway

/** Part of GatewayInstructions: an approved write for the gateway's writer. */
export interface GatewayWrite {
  id: string;
  key: string;
  nodeId: string;
  datatype: string;
  value: WriteValue;
  min?: number;
  max?: number;
  maxStep?: number;
  /** Node of the PLC-side enable bit; the writer reads it just before writing and refuses unless it is true. */
  enableNodeId: string;
  expiresAt: string;
}

/** Part of GatewaySync: what the writer did. */
export interface WriteResult {
  id: string;
  ok: boolean;
  before?: WriteValue | null;
  after?: WriteValue | null;
  error?: string;
  at: string;
}
