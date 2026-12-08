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
];
