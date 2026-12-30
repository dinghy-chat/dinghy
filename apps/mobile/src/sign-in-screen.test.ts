import { beforeEach, expect, test, vi } from "vitest";
import { verifyEmailCode, verifyTotp } from "./auth";
import { clearAlerts } from "./notifications";
import { SignInScreen } from "./sign-in-screen";
import { render, resetHooks } from "./test-hooks";
import { day } from "./theme";

// Node reads a required picture as code. Metro gives the app a number for it.
vi.hoisted(() => {
  require.extensions[".png"] = () => undefined;
});
vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("react-native", () => ({
  Image: "Image",
  Keyboard: { dismiss: vi.fn() },
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Text: "Text",
  TextInput: "TextInput",
  useWindowDimensions: () => ({ width: 402, height: 874 }),
  View: "View",
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("./app-version", () => ({ AppVersion: "AppVersion" }));
vi.mock("./auth", () => ({
  CLOUD_ORIGIN: "https://app.dinghy.chat",
  requestEmailCode: vi.fn(async (origin: string, email: string) => ({
    origin,
    email,
    expiresInSeconds: 600,
    resendAfterSeconds: 0,
  })),
  verifyEmailCode: vi.fn(),
  verifyTotp: vi.fn(),
}));
vi.mock("./common", () => ({ readableError: (failure: Error) => failure.message }));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./icon", () => ({ Icon: "Icon" }));
vi.mock("./notifications", () => ({ clearAlerts: vi.fn() }));
vi.mock("./sheet", () => ({ Sheet: "Sheet" }));

type Element = { type: unknown; props: Record<string, unknown> };

/** Every element the screen draws. */
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node !== "object" || node === null || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}

const onSignedIn = vi.fn();
const draw = () =>
  elements(
    render(() =>
      SignInScreen({ palette: day, topInset: 0, bottomInset: 0, onSignedIn }),
    ) as unknown,
  );
const field = (label: string) => draw().find(({ props }) => props.label === label)?.props;
const button = (label: string) =>
  draw().find(
    ({ type, props }) =>
      type === "Pressable" && elements(props.children).some((one) => one.props.children === label),
  )?.props;
/** Calls what a field or a button does on an event. */
const call = (props: Element["props"] | undefined, name: string, ...args: unknown[]) => {
  if (!props) throw new Error(`Nothing on the screen has this ${name}`);
  (props[name] as (...args: unknown[]) => void)(...args);
};
const type = (label: string, value: string) => call(field(label), "onChange", value);
const press = async (label: string) => {
  call(button(label), "onPress");
  await new Promise((resolve) => setTimeout(resolve));
};

beforeEach(() => {
  resetHooks();
  vi.clearAllMocks();
});

test("the sign-in screen clears the alerts and the icon's count of the last account", () => {
  draw();
  draw();
  expect(clearAlerts).toHaveBeenCalledOnce();
});

test("the second step takes 6 digits on a number pad, or a recovery code on a full keyboard", async () => {
  vi.mocked(verifyEmailCode).mockResolvedValue({
    status: "totp_required",
    challenge: "challenge",
    expiresInSeconds: 300,
  });
  type("Email address", "ana@example.com");
  await press("Email me a code");
  type("Email code", "123456");
  await press("Continue");

  expect(field("Authenticator code")?.keyboardType).toBe("number-pad");
  type("Authenticator code", "12345");
  expect(button("Continue")?.disabled).toBe(true);
  type("Authenticator code", "654 321");
  await press("Continue");
  expect(verifyTotp).toHaveBeenLastCalledWith("https://app.dinghy.chat", "challenge", "654321");

  await press("Use a recovery code");
  expect(field("Authenticator code")).toBeUndefined();
  expect(field("Recovery code")).toMatchObject({ value: "" });
  expect(field("Recovery code")?.keyboardType).toBeUndefined();
  type("Recovery code", "abcd-efgh-2345-mnop");
  await press("Continue");
  expect(verifyTotp).toHaveBeenLastCalledWith(
    "https://app.dinghy.chat",
    "challenge",
    "abcd-efgh-2345-mnop",
  );
});
