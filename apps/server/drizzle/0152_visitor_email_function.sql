-- As visitor_search_ids in 0139: lower() is not leakproof, so under row-level security Postgres does
-- not use visitor_email_idx, and each open of a contact read every visitor of the workspace. This
-- runs as its owner, reads the caller's workspace from the transaction's context, as the policies do,
-- and returns only IDs. ROWS, because the default guess of 1,000 visitors makes a scan look cheaper.
CREATE FUNCTION visitor_ids_with_email(address text)
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 5
  SET search_path = public, pg_temp
  AS $$
    SELECT v.id
    FROM visitor AS v
    WHERE v.workspace_id = current_workspace_id()
      AND v.email IS NOT NULL AND lower(v.email) = lower(address)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION visitor_ids_with_email(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION visitor_ids_with_email(text) TO dinghy_app;
--> statement-breakpoint
-- Imports store lowercase, and lookups now rely on it. An archive edited by hand could hold others.
UPDATE imported_contact SET email = lower(email) WHERE email <> lower(email);
