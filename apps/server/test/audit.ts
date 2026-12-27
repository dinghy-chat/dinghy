import { pino } from "pino";

export function captureAudit() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: "info" },
    {
      write: (line: string) => {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed.msg === "audit") lines.push(parsed);
      },
    },
  );
  return { logger, lines };
}
