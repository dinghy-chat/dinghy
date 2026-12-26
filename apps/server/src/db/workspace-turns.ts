import type { Pool } from "pg";

/**
 * Which line a transaction waits in. A stream's reads wait in their own, so a burst of sends that
 * queue on the workspace row lock cannot hold up the reads that deliver those sends. An API key's
 * lookup waits in a third, because anyone who knows a workspace's ID can ask for one with a made-up
 * token, and those must not hold up the workspace's writes. A read that can take seconds in a large
 * workspace, such as a search, waits in a fourth, so it holds up neither.
 */
export type TurnLane = "write" | "read" | "key" | "slow";

/**
 * How many transactions of one workspace may hold or wait for a pool's connections at once, in each
 * lane. Writes in a workspace take turns on its row lock, so a busy workspace's extra sends would
 * only hold connections while they wait for it, and every other workspace would wait behind them.
 * Measured locally, one workspace sends no faster with 4 to 10 at once than with 2 or 3.
 */
export const WORKSPACE_TURNS: Record<TurnLane, number> = { write: 3, read: 3, key: 3, slow: 2 };

/** The web role's pool. Over the sum of WORKSPACE_TURNS, so one workspace never holds it all. */
export const WEB_CONNECTIONS = 12;
/** The connections the web role keeps open when nobody asks for one, so a quiet server answers fast. */
export const WARM_CONNECTIONS = 2;

/** What pg's pool says when no connection frees up within `connectionTimeoutMillis`. */
export const POOL_TIMEOUT = "timeout exceeded when trying to connect";

interface Line {
  running: number;
  /** Each waiter's start, in arrival order. */
  waiting: (() => void)[];
}

const lines = new WeakMap<Pool, Map<string, Line>>();

/**
 * Runs `work`, which takes one connection from `pool`, once fewer than the lane's WORKSPACE_TURNS
 * of the workspace run in it. The rest wait in memory, not on a connection, as long as the
 * pool would make them wait, then fail as a full pool does, so a request answers 503 busy as before.
 */
export async function inTurn<T>(
  pool: Pool,
  workspaceId: string,
  lane: TurnLane,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${lane}:${workspaceId}`;
  let byWorkspace = lines.get(pool);
  if (byWorkspace === undefined) {
    byWorkspace = new Map();
    lines.set(pool, byWorkspace);
  }
  let line = byWorkspace.get(key);
  if (line === undefined) {
    line = { running: 0, waiting: [] };
    byWorkspace.set(key, line);
  }
  if (line.running < WORKSPACE_TURNS[lane]) line.running++;
  else await waitTurn(line, pool.options.connectionTimeoutMillis ?? 0);
  try {
    return await work();
  } finally {
    // A finished turn passes straight to the next waiter, so `running` stays the same.
    const next = line.waiting.shift();
    if (next !== undefined) next();
    else if (--line.running === 0) byWorkspace.delete(key);
  }
}

/** Waits for a turn. 0 waits without limit, as pg's pool does. */
function waitTurn(line: Line, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            line.waiting.splice(line.waiting.indexOf(start), 1);
            reject(new Error(POOL_TIMEOUT));
          }, timeoutMs)
        : undefined;
    line.waiting.push(start);
  });
}
