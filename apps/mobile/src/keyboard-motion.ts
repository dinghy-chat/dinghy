import { useEffect, useState } from "react";
import { AppState, Keyboard, type KeyboardEvent, LayoutAnimation, Platform } from "react-native";

const TRANSITION_MS = 180;

export function animateControls(reduceMotion: boolean) {
  if (!reduceMotion) {
    LayoutAnimation.configureNext(
      LayoutAnimation.create(TRANSITION_MS, "easeInEaseOut", "opacity"),
    );
  }
}

/** Move the search field, tab bar and composer on the same keyboard event. */
export function useKeyboardVisible(reduceMotion: boolean) {
  const [visible, setVisible] = useState(Keyboard.isVisible());
  useEffect(() => {
    const change = (event: KeyboardEvent, shown: boolean) => {
      if (!reduceMotion) {
        if (event.duration) Keyboard.scheduleLayoutAnimation(event);
        else if (Platform.OS === "android") {
          LayoutAnimation.configureNext({
            duration: TRANSITION_MS,
            update: { type: "easeInEaseOut" },
          });
        }
      }
      setVisible(shown);
    };
    // iOS can skip the "will" events on a return from the background.
    const sync = () => setVisible(Keyboard.isVisible());
    const subscriptions = [
      Keyboard.addListener(
        Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
        (event) => change(event, true),
      ),
      Keyboard.addListener(
        Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
        (event) => change(event, false),
      ),
      AppState.addEventListener("change", (state) => {
        if (state === "active") sync();
      }),
    ];
    if (Platform.OS === "ios") {
      subscriptions.push(
        Keyboard.addListener("keyboardDidShow", sync),
        Keyboard.addListener("keyboardDidHide", sync),
      );
    }
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [reduceMotion]);
  return visible;
}
