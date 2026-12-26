import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import { Text } from "react-native";
import { t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import type { Palette } from "./theme";

export function AppVersion({ palette }: { palette: Palette }) {
  if (!nativeApplicationVersion || !nativeBuildVersion) return null;
  return (
    <Text
      selectable
      style={{
        textAlign: "center",
        fontFamily: fonts.body,
        fontSize: 14,
        marginTop: 16,
        color: palette.sub,
      }}
    >
      {t("mobileAppVersion", { version: nativeApplicationVersion, build: nativeBuildVersion })}
    </Text>
  );
}
