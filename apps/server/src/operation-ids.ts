const WORKSPACE = "/v1/operator/workspaces/{workspaceId}";
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

type PathItem = { [method in (typeof METHODS)[number]]?: { operationId?: string } };

const singular = (word: string) => word.replace(/ies$/, "y").replace(/s$/, "");
const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * An operation's name, from its method and path: `getWorkspaceConversations` lists them, and
 * `getWorkspaceConversation` reads one. A path never changes inside `/v1`, so neither does its name.
 */
function operationId(method: string, path: string): string {
  const segments = path.replace(WORKSPACE, "/workspace").replace("/v1/", "/").split("/");
  const names = segments.map((segment, index) => {
    if (segment.startsWith("{")) return "";
    const isOne = segments[index + 1]?.startsWith("{") && !segment.startsWith("by-");
    return (isOne ? singular(segment) : segment).split(/[-_.]/).map(capitalized).join("");
  });
  return method + names.join("");
}

/** Names every operation, because code generators and AI function calling need the names. */
export function nameOperations(paths: Record<string, PathItem>): void {
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (operation !== undefined) operation.operationId = operationId(method, path);
    }
  }
}
