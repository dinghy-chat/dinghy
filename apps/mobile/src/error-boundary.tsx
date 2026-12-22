import { Component, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import type { Palette } from "./theme";

/**
 * Shows a way back when a screen fails to draw, where the app would close. Trying again draws the
 * app anew. Drafts and unsent replies are on the phone, so they are still there.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; palette: Palette },
  { hasFailed: boolean }
> {
  override state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  override render() {
    const { children, palette } = this.props;
    if (!this.state.hasFailed) return children;
    return (
      <View style={[s.page, { backgroundColor: palette.paper }]}>
        <Text accessibilityRole="header" style={[s.title, { color: palette.ink }]}>
          {t("mobileCrashTitle")}
        </Text>
        <Text style={[s.text, { color: palette.sub }]}>{t("mobileCrashText")}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => this.setState({ hasFailed: false })}
          style={({ pressed }) => [
            s.button,
            { backgroundColor: palette.blue, opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <Text style={[s.buttonText, { color: palette.onBlue }]}>{t("mobileRetry")}</Text>
        </Pressable>
      </View>
    );
  }
}

const s = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 10 },
  title: { fontFamily: fonts.displayBold, fontSize: 24, textAlign: "center" },
  text: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21, textAlign: "center" },
  button: {
    marginTop: 10,
    minHeight: 46,
    borderRadius: 23,
    paddingHorizontal: 24,
    justifyContent: "center",
  },
  buttonText: { fontFamily: fonts.semibold, fontSize: 15 },
});
