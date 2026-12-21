/**
 * v0.18 licences: an offline, signed licence file (no phone-home; plant networks are often air-gapped).
 *
 * The file is JSON:
 *   { "format": "tagzon-licence/1", "keyId": "<8 hex>", "payload": "<JSON text of LicencePayload>",
 *     "signature": "<base64 Ed25519 signature over the UTF-8 bytes of payload>" }
 * LogiPulse signs it with its private key (tools/licence); the server checks it against public keys built into the
 * code. Without a licence the product runs as the free tier: one machine, core functions.
 *
 * Routes:
 *   GET    /api/licence          LicenceStatus (any signed-in user)
 *   PUT    /api/licence          LicenceInstallInput -> LicenceStatus (admin; audited)
 *   DELETE /api/licence          back to the free tier (admin; audited)
 *   PUT    /api/licence/seats    LicenceSeatsInput -> LicenceStatus (admin; audited): which machines the licence covers
 * A request the licence does not allow is refused with 403 and code 'licence'.
 */

/**
 * Functions beyond the core. Core (always, for every covered machine): machines, program import and versions, code,
 * cross-reference, I/O list, HMI viewer, documents, QR labels and public machine pages, export, users and audit.
 */
export type LicenceFeature = 'logbook' | 'alarms' | 'lifecycle' | 'live' | 'write' | 'ai';
export const LICENCE_FEATURES: readonly LicenceFeature[] = ['logbook', 'alarms', 'lifecycle', 'live', 'write', 'ai'];

/** Licence types of the Software Licence Terms (EULA clause 2). */
export type LicenceType = 'free' | 'subscription' | 'site' | 'migration' | 'oem' | 'pilot' | 'internal';

export interface LicencePayload {
  /** Licence id (e.g. the order number). */
  id: string;
  type: LicenceType;
  customer: string;
  site?: string;
  /** Machines covered; null = every machine of the site (site licence). */
  machines: number | null;
  features: LicenceFeature[];
  /** When set, the licence works only on this installation (shown on the licence page). */
  installationId?: string;
  issuedAt: string;
  validFrom?: string;
  /** Absent = no end date (perpetual). */
  expiresAt?: string;
  /** Days after expiresAt during which everything still works, with a warning (default 14). */
  graceDays?: number;
  notes?: string;
}

export interface LicenceFile {
  /** v0.21: files issued before the rename to Tagzon say "technician-licence/1" and stay valid. */
  format: 'tagzon-licence/1' | 'technician-licence/1';
  keyId: string;
  payload: string;
  signature: string;
}

/**
 * free: no licence installed (one machine, core functions);
 * active: a valid licence; grace: expired but within the grace days (everything works, with a warning);
 * expired: past the grace days: every machine is read-only, live functions stop, export still works;
 * pending: the licence starts later (validFrom), the free tier applies until then.
 */
export type LicenceState = 'free' | 'active' | 'grace' | 'expired' | 'pending';

export type LicenceWarning = 'expiring' | 'grace' | 'expired' | 'pending' | 'uncovered';

export interface LicenceStatus {
  state: LicenceState;
  /** The installed licence (also when expired or pending). */
  licence?: LicencePayload;
  /** What applies now. */
  features: LicenceFeature[];
  machines: {
    /** null = unlimited. */
    limit: number | null;
    /** Active (not retired) machines. */
    active: number;
    /** Active machines the licence covers; the others are read-only. */
    covered: string[];
  };
  /** This installation's id, for ordering a licence bound to it. */
  installationId: string;
  /** Days until expiry (negative once expired); absent without an end date. */
  daysLeft?: number;
  /** For a banner: expiring within 30 days, in grace, expired, starts later, active machines not covered. */
  warnings: LicenceWarning[];
  installedAt?: string;
  installedByName?: string;
}

export interface LicenceInstallInput {
  /** The licence file's text. */
  file: string;
}

export interface LicenceSeatsInput {
  /** The machines the licence should cover (at most the licence's machine count). */
  machineIds: string[];
}
