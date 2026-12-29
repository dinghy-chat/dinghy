GRANT SELECT ON cloud_day TO dinghy_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON cloud_day TO dinghy_worker;
--> statement-breakpoint
-- Discovery returns IDs only. The report still enters each workspace with the normal app role.
CREATE FUNCTION cloud_customer_ids(include_pending boolean) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT w.id FROM workspace w
    WHERE w.deleted_at IS NULL AND ((include_pending AND NOT w.active) OR EXISTS
      (SELECT FROM subscription s WHERE s.workspace_id = w.id AND s.paid_at IS NOT NULL))
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION cloud_customer_ids(boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION cloud_customer_ids(boolean) TO dinghy_app;
