-- rampspec:transaction required

-- Drop function and table in reverse order
DROP FUNCTION IF EXISTS rampspec.cleanup_expired_multipart_sessions();
DROP TABLE IF EXISTS rampspec.multipart_upload_sessions;
