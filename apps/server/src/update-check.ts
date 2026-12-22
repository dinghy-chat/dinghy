import { createRoute, z } from "@hono/zod-openapi";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { createCache } from "./cache.ts";
import { errorAnswer, FORBIDDEN, failure, jsonAnswer, MEMBER_ERRORS } from "./errors.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { MINUTE_MS } from "./time.ts";

const LATEST_RELEASE = "https://api.github.com/repos/dinghy-chat/dinghy/releases/latest";
const REQUEST_TIMEOUT_MS = 10_000;
/** GitHub answers 60 requests an hour from one address, so an answer is kept for an hour. */
const ANSWER_CACHE_MS = 60 * MINUTE_MS;

const UNAVAILABLE = failure("update_check_failed", "Couldn't check for updates. Try again later.");

const Release = z.object({ tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/), html_url: z.url() });
type Release = z.infer<typeof Release>;
export type LatestRelease = () => Promise<Release>;

async function latestRelease(): Promise<Release> {
  const response = await fetch(LATEST_RELEASE, {
    // GitHub refuses a request without a User-Agent. This one names no server.
    headers: { accept: "application/vnd.github+json", "user-agent": "dinghy" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return Release.parse(await response.json());
}

/** Whether version `a`, such as 1.10.0, comes after version `b`. */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (const [index, part] of (left ?? []).entries()) {
    const other = right?.[index] ?? 0;
    if (part !== other) return part > other;
  }
  return false;
}

const checkRoute = createRoute({
  method: "get",
  path: `${WORKSPACE_PREFIX}/{workspaceId}/update`,
  security: SESSION,
  summary:
    "Check GitHub for the latest Dinghy release. Only owners on self-hosted servers can check. The server caches the result for an hour",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer(
      "This server's version and the newest one",
      z.object({
        current: z.string(),
        latest: z.string(),
        isNewer: z.boolean(),
        /** The release's notes. */
        url: z.string(),
      }),
    ),
    ...MEMBER_ERRORS,
    403: errorAnswer("forbidden: only an owner can check for updates"),
    502: errorAnswer("update_check_failed: could not get the latest release from GitHub"),
  },
});

/** Tells an owner about a newer release, when they ask. Dinghy Cloud updates itself. */
export function registerUpdateCheck(
  app: App,
  current: string,
  latest: LatestRelease = latestRelease,
): void {
  const releases = createCache<Release>(ANSWER_CACHE_MS, 1);
  app.openapi(checkRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const release = await releases("latest", latest).catch(() => null);
    if (release === null) return c.json(UNAVAILABLE, 502);
    const version = release.tag_name.slice(1);
    return c.json(
      { current, latest: version, isNewer: isNewer(version, current), url: release.html_url },
      200,
    );
  });
}
