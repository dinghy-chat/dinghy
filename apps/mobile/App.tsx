import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState } from "react";
import { Appearance, Linking, StatusBar, useColorScheme } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { readSession } from "./src/auth";
import { fontFiles } from "./src/fonts";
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
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // A link that the app claims waits here while the operator signs in.
  const [link, setLink] = useState<string | null>(null);
  const isNight = displayTheme(session != null, theme ?? "system", systemTheme) === "dark";
  const palette = isNight ? night : day;
  // Native alerts, action sheets and keyboards follow the app's theme, not the phone's.
  const nativeTheme =
    session == null ? "light" : theme === "light" || theme === "dark" ? theme : "unspecified";
  useEffect(() => Appearance.setColorScheme(nativeTheme), [nativeTheme]);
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
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    void readSession().then(
      (storedSession) => {
        if (active) setSession(storedSession);
      },
      () => {
        if (active) setSession(null);
      },
    );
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
    theme !== undefined && session !== undefined && (fontsLoaded || fontError !== null);
  useEffect(() => {
    if (isReady) SplashScreen.hide();
  }, [isReady]);
  if (!isReady) return null;
  return (
    <>
      <StatusBar barStyle={isNight ? "light-content" : "dark-content"} />
      {session === null ? (
        <SignInScreen
          topInset={insets.top}
          bottomInset={insets.bottom}
          onSignedIn={setSession}
          palette={palette}
        />
      ) : (
        <SignedInApp
          key={`${session.origin}-${session.workspace.id}-${session.operator.id}`}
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
