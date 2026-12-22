import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { t } from "../../operator/src/text.ts";
import { locksAfter } from "./app-lock-time";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import type { Palette } from "./theme";
import { AppLockedContext } from "./use-app-activity";

const LOCK_KEY = "dinghy.native.app-lock.v1";

/** A choice that cannot be read counts as on, so a failure never opens a locked app. */
export async function readAppLock(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(LOCK_KEY)) === "on";
  } catch {
    return true;
  }
}

async function saveAppLock(isOn: boolean): Promise<void> {
  if (!isOn) return SecureStore.deleteItemAsync(LOCK_KEY);
  await SecureStore.setItemAsync(LOCK_KEY, "on", {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

/** Whether the phone itself has a passcode, a face or a fingerprint to ask for. */
const canAsk = async () =>
  (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE;

/** Asks for the face, the fingerprint or the passcode of the phone. */
const ask = async () =>
  (await LocalAuthentication.authenticateAsync({ promptMessage: t("mobileUnlockPrompt") })).success;

/** Turns the lock on or off, and says whether it did. Both ask, so nobody else can change it. */
export async function changeAppLock(isOn: boolean): Promise<boolean> {
  if (isOn && !(await canAsk())) throw new Error(t("mobileAppLockNoPasscode"));
  if ((await canAsk()) && !(await ask())) return false;
  await saveAppLock(isOn);
  return true;
}

/** Above everything the app draws, also a sheet that was open. */
function Cover({ children }: { children: ReactNode }) {
  if (Platform.OS === "ios") return <FullWindowOverlay>{children}</FullWindowOverlay>;
  return (
    <Modal onRequestClose={() => undefined} statusBarTranslucent navigationBarTranslucent visible>
      {children}
    </Modal>
  );
}

/**
 * Asks for the phone's own unlock at the start and after a time away. Until the first unlock the
 * app is not drawn, so nothing loads. After it, the app stays as it was under the cover, with the
 * open conversation, the draft and a tapped alert, but reads and sends nothing.
 */
export function AppLock({
  children,
  isOn,
  palette,
}: {
  children: ReactNode;
  isOn: boolean;
  palette: Palette;
}) {
  const [isLocked, setLocked] = useState(isOn);
  const [wasOpened, setOpened] = useState(!isOn);
  const awaySince = useRef<number | null>(null);
  const isAsking = useRef(false);

  useEffect(() => {
    // A lock that was just turned on asked already.
    if (!isOn) return setLocked(false);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") awaySince.current ??= Date.now();
      if (state !== "active") return;
      if (locksAfter(awaySince.current, Date.now())) {
        Keyboard.dismiss();
        setLocked(true);
      }
      awaySince.current = null;
    });
    return () => subscription.remove();
  }, [isOn]);

  const unlock = useCallback(async () => {
    if (isAsking.current) return;
    isAsking.current = true;
    try {
      // Someone who took the passcode off the phone knew it, and must not be locked out for good.
      if (!(await canAsk()) || (await ask())) {
        setLocked(false);
        setOpened(true);
      }
    } catch {
      // The button asks again.
    } finally {
      isAsking.current = false;
    }
  }, []);
  const asks = isOn && isLocked;
  useEffect(() => {
    if (asks) void unlock();
  }, [asks, unlock]);

  const page = asks && (
    <View style={[s.page, { backgroundColor: palette.paper }]}>
      <Icon color={palette.sub} name="lock" size={34} />
      <Text accessibilityRole="header" style={[s.title, { color: palette.ink }]}>
        {t("mobileLocked")}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void unlock()}
        style={({ pressed }) => [
          s.button,
          { backgroundColor: palette.blue, opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <Text style={[s.buttonText, { color: palette.onBlue }]}>{t("mobileUnlock")}</Text>
      </Pressable>
    </View>
  );
  if (!wasOpened) return page || null;
  return (
    <>
      <AppLockedContext.Provider value={asks}>{children}</AppLockedContext.Provider>
      {page && <Cover>{page}</Cover>}
    </>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 32 },
  title: { fontFamily: fonts.displayBold, fontSize: 24 },
  button: { minHeight: 46, borderRadius: 23, paddingHorizontal: 26, justifyContent: "center" },
  buttonText: { fontFamily: fonts.semibold, fontSize: 15 },
});
