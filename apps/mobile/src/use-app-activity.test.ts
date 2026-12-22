import { expect, test, vi } from "vitest";
import { useForeground } from "./use-app-activity";

const app = vi.hoisted(() => ({ isLocked: false }));
vi.mock("react", () => ({
  createContext: () => null,
  useContext: () => app.isLocked,
  useEffect: () => undefined,
  useState: (initial: () => unknown) => [initial(), () => undefined],
}));
vi.mock("react-native", () => ({ AppState: { currentState: "active" } }));

test("an app under its lock counts as one in the background", () => {
  expect(useForeground()).toBe(true);
  app.isLocked = true;
  expect(useForeground()).toBe(false);
});
