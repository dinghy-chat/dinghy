// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

/** Counts an event that no browser reports, against the workspace and with no customer details. */
export async function captureWorkspaceEvent(
  { host, key }: { host: string; key: string },
  event: "widget installed" | "subscription paid",
  workspaceId: string,
): Promise<void> {
  const response = await fetch(`${host}/i/v0/e/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({
      api_key: key,
      event,
      distinct_id: `workspace:${workspaceId}`,
      properties: { workspace_id: workspaceId, $process_person_profile: false, $ip: null },
    }),
  });
  if (!response.ok) throw new Error(`PostHog capture returned ${response.status}`);
}
