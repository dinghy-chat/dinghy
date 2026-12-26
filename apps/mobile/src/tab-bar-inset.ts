import { createContext, useContext } from "react";

/** Space a scrolling tab needs to expose its last row above the floating tab bar. */
export const TabBarInsetContext = createContext(0);
export const useTabBarInset = () => useContext(TabBarInsetContext);

const DOCK_GAP_PT = 6;

/** UIKit leaves space under the capsule. Adding the home indicator inset again lifts both bars. */
export function dockBottomPadding(
  bottomInset: number,
  hasNativeBar: boolean,
  keyboardVisible: boolean,
) {
  if (keyboardVisible) return DOCK_GAP_PT;
  return hasNativeBar ? 0 : bottomInset + DOCK_GAP_PT;
}
