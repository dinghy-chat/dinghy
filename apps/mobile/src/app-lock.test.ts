import * as SecureStore from "expo-secure-store";
import { expect, test, vi } from "vitest";
import { readAppLock } from "./app-lock";

vi.mock("expo-secure-store", () => ({ getItemAsync: vi.fn() }));
vi.mock("expo-local-authentication", () => ({}));
vi.mock("react-native", () => ({ StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock("react-native-screens", () => ({}));
vi.mock("./fonts", () => ({ fonts: {} }));
vi.mock("./icon", () => ({}));

test("the app locks when the phone cannot read whether it should", async () => {
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(null);
  expect(await readAppLock()).toBe(false);
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce("on");
  expect(await readAppLock()).toBe(true);
  vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error("Keychain"));
  expect(await readAppLock()).toBe(true);
});
