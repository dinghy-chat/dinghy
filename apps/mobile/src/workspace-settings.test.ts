import { fetch } from "expo/fetch";
import { afterEach, expect, test, vi } from "vitest";
import { opensSupportChat } from "../../operator/src/inbox-address.ts";
import { t } from "../../operator/src/text.ts";
import { jsonResponse, session } from "../api-fixture.ts";
import { DinghyApi } from "./api";
import { Invitations } from "./invitations";
import { render, resetHooks } from "./test-hooks";
import { workspaceLinks } from "./workspace-links";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("react-native", () => ({
  Keyboard: { dismiss: vi.fn() },
  View: "View",
  Pressable: "Pressable",
  TextInput: "TextInput",
  Text: "Text",
}));
vi.mock("./contact-parts", () => ({ useCopy: () => ({ copied: false }) }));
vi.mock("./icon", () => ({ Icon: "Icon" }));
vi.mock("./inbox-styles", () => ({ inboxStyles: {} }));
vi.mock("./common", () => ({ readableError: (error: Error) => error.message }));

const api = new DinghyApi(session);
const request = vi.mocked(fetch);
const base = `${session.origin}/v1/operator/workspaces/workspace-1`;
const cloud = { billing: true, contact: "support@example.org" };
const invite = { email: "jo@example.org", id: "jo", role: "member", expiresAt: "2030-01-01" };
afterEach(() => {
  request.mockReset();
  resetHooks();
});

test("web links keep the workspace and meet the same role and hosting limits as the web app", () => {
  const members = workspaceLinks(session, cloud, "member", true);
  expect(members.pages.map((link) => link.url)).toEqual([
    `${session.origin}/campaigns?workspace=workspace-1`,
  ]);
  const admin = workspaceLinks(session, cloud, "admin", true);
  expect(admin.pages.map((link) => new URL(link.url).pathname)).toEqual([
    "/campaigns",
    "/settings/workspace",
    "/settings/articles",
    "/settings/import",
    "/settings/automations",
    "/settings/developers",
  ]);
  const owner = workspaceLinks(session, cloud, "owner", true);
  expect(owner.pages.map((link) => link.title)).toEqual(
    expect.arrayContaining([t("mobileEmailSetup"), t("pageHistory"), t("pageBilling")]),
  );
  for (const { url } of owner.pages) {
    const target = new URL(url);
    expect(target.origin).toBe(session.origin);
    expect(target.search).toBe("?workspace=workspace-1");
    expect(url).not.toContain(session.session);
  }
  const self = workspaceLinks(session, { billing: false, contact: null }, "owner", false);
  expect(self.chat).toBeNull();
  expect(self.pages.some((page) => page.title === t("pageBilling"))).toBe(false);
  expect(self.pages.some((page) => page.title === t("emailInboxTitle"))).toBe(true);
});

test("the browser opens support only in the workspace the phone named", () => {
  const { chat } = workspaceLinks(session, cloud, "member", false);
  const target = new URL(chat?.url ?? "");
  expect(opensSupportChat(session.workspace.id, target)).toBe(true);
  expect(opensSupportChat("other", target)).toBe(false);
  target.pathname = "/settings";
  expect(opensSupportChat(session.workspace.id, target)).toBe(false);
});

test("usage reports load without a preview until requested and change only after a choice", async () => {
  const settings = { enabled: false, locked: false, preview: null };
  request
    .mockResolvedValueOnce(jsonResponse(null))
    .mockResolvedValueOnce(jsonResponse({ ...settings, preview: { version: "0.102.0" } }))
    .mockResolvedValueOnce(jsonResponse({ ...settings, enabled: true }));
  expect(await api.usageReports()).toBeNull();
  expect((await api.usageReports(true))?.preview).toEqual({ version: "0.102.0" });
  expect((await api.setUsageReports(true)).enabled).toBe(true);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    `${base}/telemetry`,
    `${base}/telemetry?preview=true`,
    `${base}/telemetry`,
  ]);
  expect(request.mock.calls[2]?.[1]).toMatchObject({ method: "POST", body: '{"enabled":true}' });
});

test("Cloud tips change independently of alerts and an existing sender remains accessible", async () => {
  request
    .mockResolvedValueOnce(jsonResponse({ productUpdates: false }))
    .mockResolvedValueOnce(jsonResponse({ isAvailable: false, sender: null }))
    .mockResolvedValueOnce(jsonResponse({ isAvailable: false, sender: { status: "broken" } }));
  await api.setAlerts({ productUpdates: false });
  expect(request).toHaveBeenCalledWith(
    `${base}/alerts`,
    expect.objectContaining({
      method: "PATCH",
      body: '{"productUpdates":false}',
    }),
  );
  expect(await api.canSetSender()).toBe(false);
  expect(await api.canSetSender()).toBe(true);
});

test("only a server without mail gives the phone an invite link to copy", async () => {
  request
    .mockResolvedValueOnce(jsonResponse({ ...invite, token: null }))
    .mockResolvedValueOnce(jsonResponse({ ...invite, token: "workspace.a+b" }))
    .mockResolvedValueOnce(jsonResponse({ ok: true }));
  expect(await api.createInvite(invite.email, "member")).toEqual({ invite, link: null });
  expect(await api.createInvite(invite.email, "member")).toEqual({
    invite,
    link: `${session.origin}/invite?token=workspace.a%2Bb`,
  });
  await api.revokeInvite(invite.id);
  expect(request).toHaveBeenLastCalledWith(
    `${base}/invites/jo`,
    expect.objectContaining({ method: "DELETE" }),
  );
});

type Node = {
  type: unknown;
  props: {
    children: Node;
    onPress(): void;
    onChangeText(s: string): void;
    accessibilityRole: string;
  };
};
function controls(node: Node, type: string): Node["props"][] {
  if (Array.isArray(node)) return node.flatMap((child) => controls(child, type));
  if (!node?.props) return [];
  return [...(node.type === type ? [node.props] : []), ...controls(node.props.children, type)];
}

test("only owners can grant admin access, including when a role changes with Team open", async () => {
  const service = {
    invites: async () => ({ invites: [] }),
    createInvite: vi.fn(async () => ({ invite, link: null })),
  };
  const show = (owner: boolean, canInvite = true) =>
    render(() =>
      Invitations({
        api: service,
        owner,
        canInvite,
        palette: {},
        busy: false,
        setBusy: vi.fn(),
      } as never),
    ) as unknown as Node;
  expect(controls(show(false, false), "TextInput")).toHaveLength(0);
  await Promise.resolve();
  const screen = show(true);
  controls(screen, "TextInput")[0]?.onChangeText(" jo@example.org ");
  const choices = controls(screen, "Pressable").filter((p) => p.accessibilityRole === "radio");
  expect(choices).toHaveLength(2);
  choices[1]?.onPress();
  const admin = controls(show(false), "Pressable");
  expect(admin).toHaveLength(1);
  admin[0]?.onPress();
  expect(service.createInvite).toHaveBeenCalledExactlyOnceWith(invite.email, "member");
});
