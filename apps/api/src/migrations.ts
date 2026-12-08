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
];
