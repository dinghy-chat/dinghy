import type { TestDatabase } from "./database.ts";

/**
 * The plan of a statement as the app runs it: in the app role, under row-level security, which
 * keeps some conditions out of an index scan. The tables are tiny, so a scan of a whole table and a
 * sort are made to look as costly as they would be.
 */
export async function appPlan(
  database: TestDatabase,
  workspaceId: string,
  { query, params }: { query: string; params: unknown[] },
): Promise<string> {
  const client = await database.connect("app", 1).pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.workspace_id', $1, true)", [workspaceId]);
    // A handful of rows makes any plan cheap, and once autovacuum has counted them the planner may
    // pick a bitmap scan and a sort. These test that the index serves the page in order.
    await client.query("set local enable_seqscan = off");
    await client.query("set local enable_bitmapscan = off");
    await client.query("set local enable_sort = off");
    const plan = await client.query<{ "QUERY PLAN": string }>(`explain ${query}`, params);
    return plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
  } finally {
    await client.query("rollback");
    client.release();
  }
}
