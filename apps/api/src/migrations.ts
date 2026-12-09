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
];
