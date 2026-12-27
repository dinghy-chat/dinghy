import type { Session } from "./src/types.ts";

export const session: Session = {
  origin: "https://chat.example.com",
  session: "__Secure-better-auth.session_token=native-session",
  operator: { id: "operator-1", name: "Ana" },
  workspace: { id: "workspace-1", name: "Support" },
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
