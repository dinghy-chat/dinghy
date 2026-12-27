/** A call from the customer's server, with a workspace key. */
export async function workspaceRequest<T = Record<string, unknown>>(
  server: { apiOrigin: string; workspace: { id: string } },
  key: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await fetch(
    `${server.apiOrigin}/v1/operator/workspaces/${server.workspace.id}${path}`,
    {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  return { status: response.status, json: (await response.json()) as T };
}
