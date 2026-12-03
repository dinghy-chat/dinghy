CREATE FUNCTION import_staged_ended(cutoff timestamptz, max_rows integer)
  RETURNS TABLE (workspace_id uuid, job_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT s.workspace_id, s.job_id
    FROM import_staged_file AS s
    WHERE s.created_at < cutoff
      AND NOT EXISTS (
        SELECT 1 FROM import_job AS j
        WHERE j.workspace_id = s.workspace_id AND j.id = s.job_id AND j.status = 'running'
      )
    LIMIT max_rows
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION import_staged_ended(timestamptz, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION import_staged_ended(timestamptz, integer) TO dinghy_worker;
