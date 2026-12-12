-- The web role can read one server-wide aggregate. It never needs the worker's access to rows.
CREATE FUNCTION alert_metrics()
  RETURNS TABLE (
    oldest_event_seconds double precision,
    oldest_due_seconds double precision,
    retries_waiting bigint,
    retried_5m bigint,
    failures_5m bigint,
    messages_claimed bigint,
    messages_sent bigint,
    first_claim_p95_seconds double precision,
    first_sent_p95_seconds double precision
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    -- Limit before looking up recipients. One message contributes at most one time to each sample.
    WITH recent AS MATERIALIZED (
      SELECT workspace_id, seq, created_at, kind, payload ->> 'fromVisitor' AS from_visitor
      FROM event
      WHERE created_at >= now() - interval '5 minutes'
      ORDER BY created_at DESC
      LIMIT 1000
    ), timings AS (
      SELECT e.created_at, d.claimed, d.sent
      FROM recent e
      CROSS JOIN LATERAL (
        SELECT min(first_claimed_at) AS claimed,
               min(finished_at) FILTER (WHERE outcome = 'sent') AS sent
        FROM alert_delivery
        WHERE workspace_id = e.workspace_id AND event_seq = e.seq AND operator_id IS NOT NULL
      ) d
      WHERE e.kind = 'message.created' AND e.from_visitor = 'true'
    ), finished AS (
      SELECT count(*) FILTER (WHERE attempts > 1) AS retried,
             count(*) FILTER (WHERE outcome = 'failed') AS failed
      FROM alert_delivery
      WHERE finished_at >= now() - interval '5 minutes'
    )
    SELECT
      coalesce(extract(epoch FROM now() - (SELECT min(created_at) FROM event WHERE needs_alert)), 0)::float8,
      coalesce(extract(epoch FROM now() - (
        SELECT min(next_attempt_at) FROM alert_delivery
        WHERE finished_at IS NULL AND next_attempt_at <= now()
          AND (claimed_until IS NULL OR claimed_until < now())
      )), 0)::float8,
      (SELECT count(*) FROM alert_delivery
       WHERE finished_at IS NULL AND attempts > 0 AND (claimed_until IS NULL OR claimed_until < now())),
      (SELECT retried FROM finished), (SELECT failed FROM finished),
      count(claimed), count(sent),
      percentile_disc(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM claimed - created_at)::float8),
      percentile_disc(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM sent - created_at)::float8)
    FROM timings
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION alert_metrics() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION alert_metrics() TO dinghy_app;
