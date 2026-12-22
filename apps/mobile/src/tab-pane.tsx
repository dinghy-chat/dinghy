import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { BackHandler, StyleSheet, View } from "react-native";

const TabShownContext = createContext(true);

/** Whether the tab around this component is the one on screen. */
const useTabShown = () => useContext(TabShownContext);

/** How long a tab may stay hidden before what it shows is too old to come back to. */
const STALE_AFTER_MS = 60_000;

/** Refreshes a tab that comes back after a while. A quick look at another tab keeps its place. */
export function useRefreshOnReturn(refresh: () => void) {
  const latest = useRef(refresh);
  latest.current = refresh;
  const isShown = useTabShown();
  const leftAt = useRef<number | null>(null);
  useEffect(() => {
    if (!isShown) {
      leftAt.current = Date.now();
      return;
    }
    if (leftAt.current !== null && Date.now() - leftAt.current >= STALE_AFTER_MS) latest.current();
  }, [isShown]);
}

/**
 * Android's back button steps back inside the tab before it leaves the app. A tab stays mounted
 * behind the others, so it listens only while it shows.
 */
export function useHardwareBack(onBack: () => void, isActive = true) {
  const latest = useRef(onBack);
  latest.current = onBack;
  const listens = useTabShown() && isActive;
  useEffect(() => {
    if (!listens) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      latest.current();
      return true;
    });
    return () => subscription.remove();
  }, [listens]);
}

/**
 * One tab's screen. It mounts on the first visit and then stays, so its list, scroll and search are
 * still there on the way back.
 */
export function TabPane({ children, isShown }: { children: ReactNode; isShown: boolean }) {
  const [wasShown, setWasShown] = useState(isShown);
  if (isShown && !wasShown) setWasShown(true);
  if (!isShown && !wasShown) return null;
  return (
    <View
      accessibilityElementsHidden={!isShown}
      collapsable={false}
      importantForAccessibility={isShown ? "auto" : "no-hide-descendants"}
      pointerEvents={isShown ? "auto" : "none"}
      // display:none unmounts the native views on iOS, which loses the scroll position.
      style={isShown ? panes.shown : panes.hidden}
    >
      <TabShownContext.Provider value={isShown}>{children}</TabShownContext.Provider>
    </View>
  );
}

const panes = StyleSheet.create({
  shown: { flex: 1 },
  hidden: { ...StyleSheet.absoluteFill, opacity: 0 },
});
