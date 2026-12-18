-- rampspec:transaction required
-- Audit events log all mutations and significant actions within the system,
-- bounded by organization, actor, resource, and time window for observability
-- and compliance. Events are immutable and append-only.
CREATE TABLE rampspec.audit_events (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES rampspec.organizations(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  trace_id text,
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 256),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'service_account', 'system')),
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 256),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 256),
  target_type text NOT NULL CHECK (length(target_type) BETWEEN 1 AND 256),
  metadata jsonb NOT NULL DEFAULT '{}',
  metadata_hash text NOT NULL CHECK (length(metadata_hash) = 64),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (created_at >= occurred_at)
);

-- Index for efficient pagination and filtering by organization and time
CREATE INDEX audit_events_org_occurred_idx
  ON rampspec.audit_events (organization_id, occurred_at DESC, id DESC);

-- Index for filtering by actor
CREATE INDEX audit_events_org_actor_idx
  ON rampspec.audit_events (organization_id, actor_id, occurred_at DESC);

-- Index for filtering by action
CREATE INDEX audit_events_org_action_idx
  ON rampspec.audit_events (organization_id, action, occurred_at DESC);

-- Index for filtering by target
CREATE INDEX audit_events_org_target_idx
  ON rampspec.audit_events (organization_id, target_id, occurred_at DESC);

-- Index for filtering by resource type
CREATE INDEX audit_events_org_target_type_idx
  ON rampspec.audit_events (organization_id, target_type, occurred_at DESC);

-- Index for filtering by action and resource type
CREATE INDEX audit_events_org_action_type_idx
  ON rampspec.audit_events (organization_id, action, target_type, occurred_at DESC);

COMMENT ON TABLE rampspec.audit_events IS
  'Immutable append-only event log. Events record mutations and significant actions for observability and compliance auditing.';

COMMENT ON COLUMN rampspec.audit_events.id IS
  'Unique immutable event identifier (audit_<uuid>).';

COMMENT ON COLUMN rampspec.audit_events.metadata_hash IS
  'SHA-256 hash of canonical metadata JSON for verification and integrity checking.';

ALTER TABLE rampspec.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rampspec.audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_tenant ON rampspec.audit_events
  USING (organization_id = rampspec.current_organization_id())
  WITH CHECK (organization_id = rampspec.current_organization_id());
