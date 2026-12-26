import { expect, test, vi } from "vitest";
import { AppVersion } from "./app-version";
import type { Palette } from "./theme";

vi.mock("expo-application", () => ({
  nativeApplicationVersion: "2.3.4",
  nativeBuildVersion: "519",
}));
vi.mock("react-native", () => ({ Text: "Text" }));
vi.mock("./fonts", () => ({ fonts: {} }));

test("support can copy the version and build from the installed app", () => {
  const line = AppVersion({ palette: { sub: "gray" } as Palette });
  expect(line?.props).toMatchObject({
    selectable: true,
    children: "Dinghy Chat 2.3.4 (build 519)",
  });
});
