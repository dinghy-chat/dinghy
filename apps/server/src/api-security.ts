import type { OpenAPIHono } from "@hono/zod-openapi";

/** A widget route that needs the visitor's token. */
export const VISITOR_TOKEN = [{ visitorToken: [] }];
/** An operator route: the session cookie from sign-in at /v1/auth. */
export const SESSION = [{ sessionCookie: [] }];
/**
 * An operator route that a workspace API key may also call. The member check reads this, so the
 * list of what a key can do is the API document's.
 */
export const SESSION_OR_KEY = [{ sessionCookie: [] }, { apiKey: [] }, { oauth: ["conversations"] }];
/**
 * An operator route that a Setup API key may also call, such as the webhooks. A Conversations key
 * gets 403 `forbidden`. The member check reads this too.
 */
export const SESSION_OR_SETUP_KEY = [{ sessionCookie: [] }, { setupKey: [] }, { oauth: ["setup"] }];
/** A route that takes only a workspace API key or an OAuth token, such as MCP. */
export const API_KEY = [{ apiKey: [] }, { oauth: ["conversations"] }];

/** The ways to sign in that the OpenAPI document names. */
export function registerSecuritySchemes(registry: OpenAPIHono["openAPIRegistry"]): void {
  registry.registerComponent("securitySchemes", "visitorToken", {
    type: "http",
    scheme: "bearer",
    description:
      "The browser token from POST /v1/widget/{key}/visitors, or a host token: an HS256 JWT that the host site signs with the workspace's signing secret.",
  });
  registry.registerComponent("securitySchemes", "sessionCookie", {
    type: "apiKey",
    in: "cookie",
    // BetterAuth adds the __Secure- prefix on an https server.
    name: "better-auth.session_token",
    description:
      "The BetterAuth session cookie. POST /v1/auth/magic-link/verify sets it for a browser. The native sign-in routes under /v1/auth/native return its complete Cookie pair to the app. Its name is `__Secure-better-auth.session_token` on https. A write must also send the server's own Origin.",
  });
  registry.registerComponent("securitySchemes", "apiKey", {
    type: "http",
    scheme: "bearer",
    description:
      "A workspace API key, `dk_...`, that an owner or admin creates in Settings. An OAuth access token with the same permissions also works. The token grants access only to its own workspace. It needs no Origin.",
  });
  registry.registerComponent("securitySchemes", "setupKey", {
    type: "http",
    scheme: "bearer",
    description:
      "A workspace API key, `dk_...`, made with Full access, the `setup` level. It reaches what a Chats (`conversations`) key does, plus webhooks, installation, sites, test visitors, widget settings, business hours and campaign management. An OAuth access token with Full access also works. It never reaches keys, members, billing, export or the workspace's deletion.",
  });
  registry.registerComponent("securitySchemes", "oauth", {
    type: "oauth2",
    description:
      "An OAuth 2.1 access token, `dko_...`, sent as a bearer token. It works wherever an API key of its level works. The client is public and uses PKCE with S256. A server whose address is neither https nor a loopback address has no OAuth. RFC 8414 metadata is at /.well-known/oauth-authorization-server.",
    flows: {
      authorizationCode: {
        // Relative, so they are right on every server that serves this document.
        authorizationUrl: "/oauth/authorize",
        tokenUrl: "/v1/oauth/token",
        refreshUrl: "/v1/oauth/token",
        scopes: {
          conversations:
            "Chats: read, search and answer conversations, write notes, and send outbound messages.",
          setup:
            "Full access: what Chats does, and the widget's look, allowed sites, webhooks, campaigns and test visitors.",
        },
      },
    },
  });
}
