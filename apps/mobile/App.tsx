import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState } from "react";
import { Appearance, Linking, StatusBar, useColorScheme } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppLock, changeAppLock, readAppLock } from "./src/app-lock";
import { readSession } from "./src/auth";
import { ErrorBoundary } from "./src/error-boundary";
import { fontFiles } from "./src/fonts";
import { LaunchScene } from "./src/launch-scene";
import { SignInScreen } from "./src/sign-in-screen";
import { SignedInApp } from "./src/signed-in-app";
import {
  day,
  displayTheme,
  night,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "./src/theme";
import type { Session } from "./src/types";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

function AppContent() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const insets = useSafeAreaInsets();
  const systemTheme = useColorScheme();
  const [theme, setTheme] = useState<ThemePreference | undefined>(undefined);
  const [hasAppLock, setAppLock] = useState<boolean | undefined>(undefined);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // A link that the app claims waits here while the operator signs in.
  const [link, setLink] = useState<string | null>(null);
  const [isRevealed, setRevealed] = useState(false);
  const [hasLaunched, setLaunched] = useState(false);
  const isNight = displayTheme(session != null, theme ?? "system", systemTheme) === "dark";
  const palette = isNight ? night : day;
  // Native alerts, action sheets and keyboards follow the app's theme, not the phone's.
  const nativeTheme =
    session == null ? "light" : theme === "light" || theme === "dark" ? theme : "unspecified";
  useEffect(() => {
    // Until then the launch scene covers the app, in the phone's theme.
    if (isRevealed) Appearance.setColorScheme(nativeTheme);
  }, [isRevealed, nativeTheme]);
  useEffect(() => {
    let active = true;
    void readThemePreference().then(
      (saved) => {
        if (active) setTheme(saved);
      },
      () => {
        if (active) setTheme("system");
      },
    );
    void readSession().then(
      (storedSession) => {
        if (active) setSession(storedSession);
      },
      () => {
        if (active) setSession(null);
      },
    );
    void readAppLock().then((isOn) => {
      if (active) setAppLock(isOn);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    void Linking.getInitialURL().then((url) => {
      if (url) setLink(url);
    });
    const subscription = Linking.addEventListener("url", ({ url }) => setLink(url));
    return () => subscription.remove();
  }, []);
  const isReady =
    theme !== undefined &&
    hasAppLock !== undefined &&
    session !== undefined &&
    (fontsLoaded || fontError !== null);
  return (
    <>
      {isReady && (
        <ErrorBoundary palette={palette}>
          <StatusBar
            barStyle={
              (isRevealed ? isNight : systemTheme === "dark") ? "light-content" : "dark-content"
            }
          />
          {session === null ? (
            <SignInScreen
              topInset={insets.top}
              bottomInset={insets.bottom}
              onSignedIn={setSession}
              palette={palette}
            />
          ) : (
            <AppLock isOn={hasAppLock} palette={palette}>
              <SignedInApp
                key={`${session.origin}-${session.workspace.id}-${session.operator.id}`}
                hasAppLock={hasAppLock}
                isRevealed={isRevealed}
                onAppLock={async (isOn) => {
                  if (await changeAppLock(isOn)) setAppLock(isOn);
                }}
                link={link}
                onLinkOpened={() => setLink(null)}
                onSignedOut={() => setSession(null)}
                onTheme={(next) => {
                  setTheme(next);
                  void saveThemePreference(next).catch(() => undefined);
                }}
                palette={palette}
                session={session}
                theme={theme}
              />
            </AppLock>
          )}
        </ErrorBoundary>
      )}
      {!hasLaunched && (
        <LaunchScene
          isNight={systemTheme === "dark"}
          isReady={isReady}
          onLeave={() => setRevealed(true)}
          onDone={() => setLaunched(true)}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}
