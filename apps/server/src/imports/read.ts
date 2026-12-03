import type { z } from "@hono/zod-openapi";
import { type ImportHttp, SourceError } from "./source.ts";

/** A GET to a tool's API, checked against the shape the adapter reads. */
export async function readAs<T extends z.ZodType>(
  http: ImportHttp,
  url: string,
  schema: T,
  tool: string,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await http.json(url));
  if (!parsed.success) throw new SourceError(`${tool}'s answer was not in the shape Dinghy reads.`);
  return parsed.data;
}

/** Seconds since 1970, as tools such as Intercom and Front write times. */
export const fromSeconds = (seconds: number) => new Date(Math.round(seconds * 1000));
