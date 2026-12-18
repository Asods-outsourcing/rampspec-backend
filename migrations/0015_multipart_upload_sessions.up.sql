-- rampspec:transaction required

CREATE TABLE rampspec.multipart_upload_sessions (
  upload_id text PRIMARY KEY CHECK (upload_id ~ '^[a-zA-Z0-9._-]+$'),
  organization_id text NOT NULL REFERENCES rampspec.organizations(id) ON DELETE CASCADE,
  object_key text NOT NULL CHECK (object_key ~ '^evidence/'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (organization_id, object_key),
  CHECK (expires_at > created_at)
);

-- Index for identifying abandoned sessions efficiently
CREATE INDEX idx_multipart_sessions_created_org
  ON rampspec.multipart_upload_sessions(organization_id, created_at)
  WHERE expires_at > now();

-- Automatic cleanup of expired sessions
CREATE FUNCTION rampspec.cleanup_expired_multipart_sessions()
RETURNS void
SECURITY DEFINER
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM rampspec.multipart_upload_sessions
  WHERE expires_at <= now();
END;
$$;

-- Enable RLS for multipart_upload_sessions table
ALTER TABLE rampspec.multipart_upload_sessions ENABLE ROW LEVEL SECURITY;

-- Policy: users can only view sessions for their organization
CREATE POLICY "multipart_sessions_isolation"
  ON rampspec.multipart_upload_sessions
  USING (organization_id = rampspec.current_organization_id())
  WITH CHECK (organization_id = rampspec.current_organization_id());
