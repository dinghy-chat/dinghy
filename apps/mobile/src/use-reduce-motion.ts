import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Whether the phone asks for less motion, kept current while the screen is open. */
export function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useMotionPreference(true, setReduce);
  return reduce;
}

// Opening and closing animations read the latest value without restarting when it changes.
export function useReduceMotionRef(active: boolean) {
  const reduce = useRef(false);
  const update = useCallback((value: boolean) => {
    reduce.current = value;
  }, []);
  useMotionPreference(active, update);
  return reduce;
}

function useMotionPreference(active: boolean, setReduce: (value: boolean) => void) {
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (alive) setReduce(value);
    });
    const change = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      alive = false;
      change.remove();
    };
  }, [active, setReduce]);
}
