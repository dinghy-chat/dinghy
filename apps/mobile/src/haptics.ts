import * as Haptics from "expo-haptics";

// A phone with no motor, or with haptics off, does nothing, and that is no failure.
const quietly = (feedback: Promise<void>) => void feedback.catch(() => undefined);

/** A long press or a swipe took hold. */
export const tapFeedback = () => quietly(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));

/** Something the operator asked for is done, such as a closed conversation. */
export const doneFeedback = () =>
  quietly(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
