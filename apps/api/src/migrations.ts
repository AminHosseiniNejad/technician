/** Forward-only schema migrations. Never edit an applied migration; add a new one. */
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE users (
  id UUID PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'technician')),
  locale TEXT NOT NULL DEFAULT 'sv' CHECK (locale IN ('sv', 'en')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE machines (
  id UUID PRIMARY KEY,
  public_slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  site TEXT,
  line TEXT,
  serial TEXT,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE program_versions (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  seq INT NOT NULL,
  export_hash TEXT NOT NULL,
  label TEXT,
  tool TEXT NOT NULL,
  tool_version TEXT,
  plc JSONB NOT NULL,
  stats JSONB NOT NULL,
  model JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (machine_id, seq),
  UNIQUE (machine_id, export_hash)
);
CREATE TABLE documents (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'internal')),
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  version INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX documents_machine ON documents (machine_id) WHERE deleted_at IS NULL;
CREATE INDEX versions_machine ON program_versions (machine_id, seq DESC)
`,
  },
  {
    // R0: user status, machine logbook (append-only revisions), photos, handover acknowledgements, audit hash chain.
    // Logbook rows use ON DELETE RESTRICT: entries are never deleted, so a machine with entries cannot be deleted either.
    version: 2,
    sql: `
ALTER TABLE users ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE logbook_entries (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE RESTRICT,
  head_revision INT NOT NULL DEFAULT 0,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX logbook_machine_time ON logbook_entries (machine_id, occurred_at DESC);
CREATE INDEX logbook_time ON logbook_entries (occurred_at DESC);
CREATE TABLE logbook_revisions (
  entry_id UUID NOT NULL REFERENCES logbook_entries(id) ON DELETE RESTRICT,
  revision INT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('fault', 'fix', 'change', 'inspection', 'handover', 'note')),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  occurred_at TIMESTAMPTZ NOT NULL,
  downtime_minutes INT,
  safety BOOLEAN NOT NULL DEFAULT false,
  links JSONB NOT NULL DEFAULT '[]'::jsonb,
  version_id UUID,
  base_revision INT,
  conflict BOOLEAN NOT NULL DEFAULT false,
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entry_id, revision)
);
CREATE TABLE logbook_photos (
  id UUID PRIMARY KEY,
  entry_id UUID NOT NULL REFERENCES logbook_entries(id) ON DELETE RESTRICT,
  sha256 TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX logbook_photos_entry ON logbook_photos (entry_id);
CREATE TABLE handover_acks (
  entry_id UUID NOT NULL REFERENCES logbook_entries(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, user_id)
);
CREATE TABLE audit_events (
  seq BIGINT PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,
  user_id UUID,
  user_name TEXT NOT NULL,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT,
  summary TEXT NOT NULL,
  details JSONB,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
)
`,
  },
  {
    // R1: lifecycle feed bundles and advisory reviews, machine compliance data, loop checks.
    version: 3,
    sql: `
ALTER TABLE machines ADD COLUMN compliance JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE lifecycle_feeds (
  version TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  key_id TEXT NOT NULL,
  bundle_text TEXT NOT NULL,
  signature TEXT NOT NULL,
  records INT NOT NULL,
  advisories INT NOT NULL
);
CREATE TABLE advisory_reviews (
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  advisory_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('not-applicable', 'mitigated', 'accepted', 'fixed')),
  note TEXT NOT NULL DEFAULT '',
  by_name TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (machine_id, advisory_id)
);
CREATE TABLE loop_checks (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  version_id UUID NOT NULL REFERENCES program_versions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in-progress', 'completed')),
  point_keys JSONB NOT NULL,
  recheck_of UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  protocol_document_id UUID,
  logbook_entry_id UUID
);
CREATE INDEX loop_checks_machine ON loop_checks (machine_id, created_at DESC);
CREATE TABLE loop_check_results (
  seq BIGSERIAL PRIMARY KEY,
  loop_check_id UUID NOT NULL REFERENCES loop_checks(id) ON DELETE CASCADE,
  point_key TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok', 'nok', 'na')),
  note TEXT,
  checked_by_name TEXT NOT NULL,
  witness_name TEXT NOT NULL,
  symbol TEXT,
  address TEXT NOT NULL,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX loop_check_results_check ON loop_check_results (loop_check_id, point_key, seq);
CREATE TABLE loop_check_photos (
  id UUID PRIMARY KEY,
  loop_check_id UUID NOT NULL REFERENCES loop_checks(id) ON DELETE CASCADE,
  point_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX loop_check_photos_check ON loop_check_photos (loop_check_id, point_key)
`,
  },
  {
    // R2: offline alarm and stop analysis. Uploaded files keep their bytes in the file store (sha256) and their
    // parsed records here (gzip JSON); the analysis result is one gzip JSON blob per dataset. Labels live in their
    // own tables, keyed by alarm id + raise time and by stop start, so they survive re-analysis.
    version: 4,
    sql: `
CREATE TABLE alarm_datasets (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  version_id UUID NOT NULL REFERENCES program_versions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL,
  states JSONB NOT NULL DEFAULT '{}'::jsonb,
  analysed_at TIMESTAMPTZ,
  summary JSONB,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alarm_datasets_machine ON alarm_datasets (machine_id, created_at DESC);
CREATE TABLE alarm_files (
  id UUID PRIMARY KEY,
  dataset_id UUID NOT NULL REFERENCES alarm_datasets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('alarm-log', 'hmi-alarms', 'tag-log', 'stops')),
  file_name TEXT NOT NULL,
  format TEXT NOT NULL,
  row_count INT NOT NULL,
  first_at TEXT,
  last_at TEXT,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  sha256 TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  records BYTEA NOT NULL,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alarm_files_dataset ON alarm_files (dataset_id, uploaded_at);
CREATE TABLE alarm_results (
  dataset_id UUID PRIMARY KEY REFERENCES alarm_datasets(id) ON DELETE CASCADE,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE alarm_occurrence_labels (
  dataset_id UUID NOT NULL REFERENCES alarm_datasets(id) ON DELETE CASCADE,
  alarm_id TEXT NOT NULL,
  raised_at TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2')),
  cause TEXT,
  by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  by_name TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (dataset_id, alarm_id, raised_at)
);
CREATE TABLE alarm_stop_labels (
  dataset_id UUID NOT NULL REFERENCES alarm_datasets(id) ON DELETE CASCADE,
  stop_start TEXT NOT NULL,
  cause TEXT NOT NULL,
  by_id UUID REFERENCES users(id) ON DELETE SET NULL,
  by_name TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  logbook_entry_id UUID,
  PRIMARY KEY (dataset_id, stop_start)
)
`,
  },
  {
    // R3: read-only online add-on. One online connection per machine, served by one gateway (only a SHA-256 of
    // the gateway token is stored); raw samples and PLC events as delivered by the gateway, idempotent by the
    // gateway's sequence number; watch tables and trend definitions.
    version: 5,
    sql: `
CREATE TABLE online_configs (
  machine_id UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false,
  endpoint_url TEXT NOT NULL,
  username TEXT,
  sampling_ms INT NOT NULL DEFAULT 1000,
  max_items INT NOT NULL DEFAULT 200,
  retention_days INT NOT NULL DEFAULT 7,
  version_id UUID REFERENCES program_versions(id) ON DELETE SET NULL,
  gateway_id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL,
  approved_thumbprint TEXT,
  last_status JSONB,
  last_seen TIMESTAMPTZ,
  last_ack_seq BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE samples (
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  gateway_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  key TEXT NOT NULL,
  t TIMESTAMPTZ NOT NULL,
  source_time TIMESTAMPTZ,
  server_time TIMESTAMPTZ NOT NULL,
  value JSONB,
  quality TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, gateway_id, seq)
);
CREATE INDEX samples_machine_key_time ON samples (machine_id, key, t);
CREATE INDEX samples_time ON samples (t);
CREATE TABLE plc_events (
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  gateway_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('alarm', 'diagnostic')),
  event_id TEXT NOT NULL,
  text TEXT NOT NULL,
  severity INT,
  state TEXT,
  hardware_id TEXT,
  source_time TIMESTAMPTZ NOT NULL,
  server_time TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, gateway_id, seq)
);
CREATE INDEX plc_events_machine_time ON plc_events (machine_id, source_time DESC);
CREATE TABLE watch_tables (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX watch_tables_machine ON watch_tables (machine_id, created_at);
CREATE TABLE trend_defs (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  sampling_ms INT NOT NULL,
  deadband DOUBLE PRECISION,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, key)
)
`,
  },
  {
    // v0.6 program sync: upload tokens for the export helper (only a SHA-256 of the token is stored), the helper's
    // manifest and the uploader's name on program versions, "programChanged" and a non-user author name on logbook
    // revisions (NULL = default by type, so existing revisions are not rewritten), the checksum baseline confirmed
    // per machine and the drift tracker's state.
    version: 6,
    sql: `
CREATE TABLE upload_tokens (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX upload_tokens_machine ON upload_tokens (machine_id, created_at);
ALTER TABLE program_versions ADD COLUMN manifest JSONB;
ALTER TABLE program_versions ADD COLUMN source TEXT;
ALTER TABLE program_versions ADD COLUMN created_by_label TEXT;
ALTER TABLE program_versions ADD COLUMN upload_token_id UUID REFERENCES upload_tokens(id) ON DELETE SET NULL;
ALTER TABLE logbook_revisions ADD COLUMN program_changed BOOLEAN;
ALTER TABLE logbook_revisions ADD COLUMN author_label TEXT;
ALTER TABLE logbook_entries ADD COLUMN created_by_label TEXT;
ALTER TABLE logbook_entries ADD COLUMN origin TEXT;
CREATE TABLE program_baselines (
  machine_id UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  version_id UUID NOT NULL REFERENCES program_versions(id) ON DELETE CASCADE,
  standard TEXT,
  safety TEXT,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  confirmed_by_name TEXT NOT NULL
);
CREATE TABLE program_checksum_state (
  machine_id UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  standard TEXT,
  standard_quality TEXT,
  standard_at TIMESTAMPTZ,
  safety TEXT,
  safety_quality TEXT,
  safety_at TIMESTAMPTZ,
  standard_diffs INT NOT NULL DEFAULT 0,
  safety_diffs INT NOT NULL DEFAULT 0,
  first_diff_at TIMESTAMPTZ,
  drift_since TIMESTAMPTZ,
  drift_safety BOOLEAN NOT NULL DEFAULT false,
  logbook_entry_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)
`,
  },
  {
    // v0.8 online protocols: OPC UA (default, existing connections), S7-1500 Web API, S7comm (PUT/GET).
    version: 7,
    sql: `
ALTER TABLE online_configs ADD COLUMN protocol TEXT NOT NULL DEFAULT 'opcua' CHECK (protocol IN ('opcua', 'webapi', 's7'))
`,
  },
  {
    // v0.8 HMI pictures: the project graphics a version's screens use (bytes; metadata is in the model).
    version: 8,
    sql: `
CREATE TABLE hmi_graphics (
  version_id UUID NOT NULL REFERENCES program_versions(id) ON DELETE CASCADE,
  device TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  data BYTEA NOT NULL,
  PRIMARY KEY (version_id, device, name)
)
`,
  },
  {
    // v0.8 customer branding: one row (id = 1) per installation; the logo shown on the login page and top bar.
    version: 9,
    sql: `
CREATE TABLE branding (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  company_name TEXT,
  logo_mime TEXT,
  logo_sha256 TEXT,
  logo_width INTEGER,
  logo_height INTEGER,
  logo_data BYTEA,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)
`,
  },
  {
    // v0.9 single sign-on (OIDC): where a user comes from, and the IdP's subject (issuer|sub) for SSO users.
    version: 10,
    sql: `
ALTER TABLE users ADD COLUMN auth_source TEXT NOT NULL DEFAULT 'local' CHECK (auth_source IN ('local', 'oidc'));
ALTER TABLE users ADD COLUMN external_subject TEXT UNIQUE;
`,
  },
  {
    // v0.9 F9 live input check: the value changes the gateway saw while the point was watched.
    version: 11,
    sql: `
ALTER TABLE loop_check_results ADD COLUMN live_evidence JSONB;
`,
  },
  {
    // v0.9 R1 scoped access: read-only viewer role; users limited to sites and/or machines.
    version: 12,
    sql: `
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'technician', 'viewer'));
CREATE TABLE user_scopes (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('site', 'machine')),
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, kind, value)
);
`,
  },
  {
    // R4 F11 assistant: off until an admin switches it on; every question and answer is kept with its sources.
    version: 13,
    sql: `
CREATE TABLE assistant_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT false,
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider JSONB
);
CREATE TABLE assistant_conversations (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id UUID REFERENCES machines(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX assistant_conversations_user ON assistant_conversations (user_id, updated_at DESC);
CREATE TABLE assistant_turns (
  conversation_id UUID NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  messages JSONB NOT NULL,
  sources JSONB NOT NULL,
  check_result JSONB NOT NULL,
  outcome TEXT NOT NULL,
  model TEXT NOT NULL,
  usage JSONB NOT NULL,
  tool_calls INTEGER NOT NULL,
  rating SMALLINT CHECK (rating IN (-1, 1)),
  rating_comment TEXT,
  logbook_entry_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, seq)
);
`,
  },
  {
    // R4 F6 maintenance annex: drafts with snapshot sources, four-role review with signatures. Never deleted.
    version: 14,
    sql: `
CREATE TABLE maintenance_annexes (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id),
  version_id UUID NOT NULL REFERENCES program_versions(id),
  language TEXT NOT NULL CHECK (language IN ('sv', 'en')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in-review', 'approved', 'rejected')),
  round INTEGER NOT NULL DEFAULT 1,
  sections JSONB NOT NULL,
  sources JSONB NOT NULL,
  model TEXT,
  content_hash TEXT NOT NULL,
  document_id UUID,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX maintenance_annexes_machine ON maintenance_annexes (machine_id, created_at DESC);
CREATE TABLE annex_signatures (
  annex_id UUID NOT NULL REFERENCES maintenance_annexes(id),
  round INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('author', 'technical', 'safety', 'approver')),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  comment TEXT,
  content_hash TEXT NOT NULL,
  signed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (annex_id, round, role)
);
`,
  },
  {
    // v0.10 assistant: watchdog rules and holds, the activity record (trace, time, cost), unattended runs.
    version: 15,
    sql: `
ALTER TABLE assistant_settings ADD COLUMN watchdog JSONB NOT NULL DEFAULT '{"rules":[]}';
ALTER TABLE assistant_conversations ADD COLUMN hold TEXT CHECK (hold IN ('flagged', 'stopped'));
ALTER TABLE assistant_conversations ADD COLUMN automation_id UUID;
ALTER TABLE assistant_turns ADD COLUMN trace JSONB;
ALTER TABLE assistant_turns ADD COLUMN flags JSONB NOT NULL DEFAULT '[]';
ALTER TABLE assistant_turns ADD COLUMN duration_ms INTEGER;
ALTER TABLE assistant_turns ADD COLUMN cost_usd DOUBLE PRECISION;
CREATE INDEX assistant_turns_created ON assistant_turns (created_at DESC);
CREATE TABLE assistant_automations (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  machine_id UUID REFERENCES machines(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trigger JSONB NOT NULL,
  instruction TEXT NOT NULL,
  tools JSONB,
  max_tool_calls INTEGER NOT NULL DEFAULT 20,
  enabled BOOLEAN NOT NULL DEFAULT true,
  hook_token_hash TEXT,
  last_fired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE assistant_runs (
  id UUID PRIMARY KEY,
  automation_id UUID NOT NULL REFERENCES assistant_automations(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,
  event JSONB,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  conversation_id UUID REFERENCES assistant_conversations(id) ON DELETE SET NULL,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX assistant_runs_automation ON assistant_runs (automation_id, started_at DESC);
`,
  },
  {
    // v0.11: AI-generated documents (drafts reviewed by an admin before they join the machine's documents).
    version: 16,
    sql: `
ALTER TABLE documents ADD COLUMN ai_generated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE documents ADD COLUMN ai_model TEXT;
ALTER TABLE documents ADD COLUMN reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
UPDATE documents d SET ai_generated = true, ai_model = a.model
  FROM maintenance_annexes a WHERE a.document_id = d.id AND a.model IS NOT NULL;
CREATE TABLE document_drafts (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('sv', 'en')),
  title TEXT NOT NULL,
  instructions TEXT,
  body TEXT NOT NULL,
  sources JSONB NOT NULL DEFAULT '[]',
  problems JSONB NOT NULL DEFAULT '[]',
  model TEXT NOT NULL,
  cost_usd DOUBLE PRECISION,
  edited BOOLEAN NOT NULL DEFAULT false,
  incomplete BOOLEAN NOT NULL DEFAULT false,
  document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX document_drafts_machine ON document_drafts (machine_id, created_at DESC);
`,
  },
  {
    // v0.12: writing values under exclusive conditions (allow-list, limits, PLC enable bit, write level per user,
    // passkey + password per action, four eyes). Write requests are kept like the logbook (they block machine removal).
    version: 17,
    sql: `
ALTER TABLE users ADD COLUMN write_level TEXT NOT NULL DEFAULT 'none' CHECK (write_level IN ('none', 'plant', 'remote'));
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BYTEA NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports JSONB NOT NULL DEFAULT '[]',
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX passkeys_user ON passkeys (user_id);
CREATE TABLE write_settings (
  machine_id UUID PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false,
  enable_key TEXT,
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE write_allowlist (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  datatype TEXT NOT NULL,
  min_value DOUBLE PRECISION,
  max_value DOUBLE PRECISION,
  max_step DOUBLE PRECISION,
  remote_allowed BOOLEAN NOT NULL DEFAULT false,
  readback_key TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, key)
);
CREATE TABLE write_requests (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  datatype TEXT NOT NULL,
  node_id TEXT NOT NULL,
  old_value JSONB,
  new_value JSONB NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'sent', 'done', 'failed', 'rejected', 'expired', 'cancelled')),
  requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
  requested_from TEXT NOT NULL CHECK (requested_from IN ('plant', 'remote')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_from TEXT CHECK (decided_from IN ('plant', 'remote')),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  result JSONB,
  done_at TIMESTAMPTZ
);
CREATE INDEX write_requests_machine ON write_requests (machine_id, requested_at DESC);
`,
  },
  {
    // v0.13: pairing a gateway from the browser. An admin creates a one-time code (15 min); the gateway's first-run
    // page redeems it for a fresh gateway token. Only a SHA-256 of the code is stored.
    version: 18,
    sql: `
CREATE TABLE gateway_pairings (
  code_hash TEXT PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by TEXT
);
CREATE INDEX gateway_pairings_machine ON gateway_pairings (machine_id);
`,
  },
  {
    // v0.14: the AI models offered to users (each picks one by service level and cost) and the default model.
    // NULL = the provider's configured model only (as before).
    version: 19,
    sql: `
ALTER TABLE assistant_settings ADD COLUMN models JSONB;
`,
  },
  {
    // v0.15: every AI call with the token counts the API reported and its cost at list price (assistant, watchdog,
    // document drafts, automations, maintenance annex), the credit balance an admin copied from the Console, and
    // the saved conversation behind an assistant note in the logbook (a fixed copy, as it was when it was saved).
    version: 20,
    sql: `
CREATE TABLE ai_usage (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  feature TEXT NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  conversation_id UUID,
  seq INTEGER,
  ref TEXT,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_1h_tokens INTEGER NOT NULL DEFAULT 0,
  web_search_requests INTEGER NOT NULL DEFAULT 0,
  inference_geo TEXT,
  cost_usd NUMERIC(14, 6)
);
CREATE INDEX ai_usage_at ON ai_usage (at);
CREATE INDEX ai_usage_conversation ON ai_usage (conversation_id, seq);
ALTER TABLE assistant_settings ADD COLUMN credit JSONB;
CREATE TABLE assistant_transcripts (
  entry_id UUID PRIMARY KEY REFERENCES logbook_entries(id) ON DELETE RESTRICT,
  conversation_id UUID NOT NULL,
  seq INTEGER NOT NULL,
  html TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`,
  },
  {
    // v0.16: alarm service (configured alarm tree per machine, live state of each alarm point, alarm log) and the
    // archiver (archive policy per value, raw archived values, hourly rollups). The alarm log keeps the path as text,
    // so it survives deleting a node.
    version: 21,
    sql: `
CREATE TABLE alarm_tree_nodes (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES alarm_tree_nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('area', 'point')),
  name TEXT NOT NULL,
  guidance TEXT,
  sort INT NOT NULL DEFAULT 0,
  key TEXT,
  config JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alarm_tree_nodes_machine ON alarm_tree_nodes (machine_id);
CREATE TABLE alarm_states (
  node_id UUID PRIMARY KEY REFERENCES alarm_tree_nodes(id) ON DELETE CASCADE,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE alarm_log (
  id BIGSERIAL PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  node_id UUID,
  path TEXT NOT NULL,
  key TEXT,
  kind TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  state TEXT,
  severity TEXT,
  status TEXT,
  value JSONB,
  user_name TEXT,
  comment TEXT
);
CREATE INDEX alarm_log_machine_at ON alarm_log (machine_id, at DESC);
CREATE TABLE archive_pvs (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('monitor', 'scan')),
  period_ms INT NOT NULL DEFAULT 10000,
  deadband DOUBLE PRECISION NOT NULL DEFAULT 0,
  raw_days INT NOT NULL DEFAULT 365,
  rollup_days INT NOT NULL DEFAULT 3650,
  paused BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, key)
);
CREATE TABLE archive_samples (
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  t TIMESTAMPTZ NOT NULL,
  value JSONB,
  quality TEXT NOT NULL
);
CREATE INDEX archive_samples_machine_key_time ON archive_samples (machine_id, key, t);
CREATE TABLE archive_rollups (
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  bucket TIMESTAMPTZ NOT NULL,
  n INT NOT NULL,
  mn DOUBLE PRECISION,
  mx DOUBLE PRECISION,
  mean DOUBLE PRECISION,
  first JSONB,
  last JSONB,
  PRIMARY KEY (machine_id, key, bucket)
);
`,
  },
  {
    // v0.17: retiring machines (read-only, hidden from the list) and deleting machines with protected records: the
    // admin downloads an export (its SHA-256 is recorded), asks for the deletion, and after a grace period the machine
    // and all its records are deleted for good. deleted_machines is the permanent record of what was deleted.
    version: 22,
    sql: `
ALTER TABLE machines ADD COLUMN retired_at TIMESTAMPTZ;
ALTER TABLE machines ADD COLUMN retired_by_name TEXT;
ALTER TABLE machines ADD COLUMN retired_reason TEXT;
ALTER TABLE machines ADD COLUMN deletion_requested_at TIMESTAMPTZ;
ALTER TABLE machines ADD COLUMN deletion_due_at TIMESTAMPTZ;
ALTER TABLE machines ADD COLUMN deletion_by_name TEXT;
ALTER TABLE machines ADD COLUMN deletion_reason TEXT;
ALTER TABLE machines ADD COLUMN deletion_export_sha256 TEXT;
CREATE TABLE machine_exports (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  fingerprint TEXT NOT NULL,
  counts JSONB NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX machine_exports_machine ON machine_exports (machine_id, created_at DESC);
CREATE TABLE deleted_machines (
  machine_id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  site TEXT,
  line TEXT,
  serial TEXT,
  requested_at TIMESTAMPTZ,
  requested_by_name TEXT NOT NULL,
  reason TEXT,
  export_sha256 TEXT,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  counts JSONB NOT NULL
);
`,
  },
  {
    // v0.17: alarm notifications. Recipients per machine (email or SMS); every message sent or failed is logged.
    version: 23,
    sql: `
CREATE TABLE alarm_recipients (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  address TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (machine_id, channel, address)
);
CREATE TABLE alarm_notifications (
  id UUID PRIMARY KEY,
  machine_id UUID NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  recipient_id UUID REFERENCES alarm_recipients(id) ON DELETE SET NULL,
  recipient_name TEXT NOT NULL,
  channel TEXT NOT NULL,
  address TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  alarms INT NOT NULL,
  text TEXT NOT NULL,
  error TEXT,
  test BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX alarm_notifications_machine ON alarm_notifications (machine_id, at DESC);
`,
  },
  {
    // v0.18 licence: the installed signed licence file, this installation's id, the licence clock, covered machines
    version: 24,
    sql: `
CREATE TABLE licence_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  installation_id UUID NOT NULL,
  file TEXT,
  installed_at TIMESTAMPTZ,
  installed_by_name TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE machines ADD COLUMN licence_seat BOOLEAN NOT NULL DEFAULT false;
`,
  },
];
