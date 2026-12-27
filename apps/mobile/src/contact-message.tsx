import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MESSAGE_MAX } from "../../../packages/widget/src/shared.ts";
import { t } from "../../operator/src/text.ts";
import { ApiError, type DinghyApi } from "./api";
import { readableError } from "./common";
import { fonts } from "./fonts";
import { doneFeedback } from "./haptics";
import { Sheet } from "./sheet";
import type { Palette } from "./theme";

/** One message to a contact outside a chat. Their answer starts a conversation. */
export function ContactMessageSheet({
  api,
  contactId,
  name,
  onClose,
  palette,
  visible,
}: {
  api: Pick<DinghyApi, "sendOutbound">;
  contactId: string;
  name: string;
  onClose(): void;
  palette: Palette;
  visible: boolean;
}) {
  const [body, setBody] = useState("");
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The same text keeps its ID, so a retry after a lost answer cannot send it twice.
  const attempts = useRef(new Map<string, string>());
  const text = body.trim();

  async function send() {
    if (isSending || text === "") return;
    const clientId = attempts.current.get(text) ?? randomUUID();
    attempts.current.set(text, clientId);
    setSending(true);
    setError(null);
    try {
      await api.sendOutbound(contactId, clientId, text);
      attempts.current.clear();
      setBody("");
      doneFeedback();
      onClose();
    } catch (failure) {
      // The server answered no, or nobody knows whether the message went out.
      const isRefused = failure instanceof ApiError && failure.status < 500;
      setError(isRefused ? readableError(failure) : t("outboundUnconfirmed"));
    } finally {
      setSending(false);
    }
  }

  const isDisabled = isSending || text === "";
  return (
    <Sheet
      dismissible={!isSending}
      onClose={() => {
        if (!isSending) onClose();
      }}
      palette={palette}
      title={t("outboundMessageTo", { name })}
      visible={visible}
    >
      <View style={s.body}>
        <Text style={[s.help, { color: palette.sub }]}>{t("outboundMessageHelp")}</Text>
        <TextInput
          accessibilityLabel={t("outboundMessageLabel")}
          editable={!isSending}
          maxLength={MESSAGE_MAX}
          multiline
          onChangeText={setBody}
          placeholder={t("outboundMessageLabel")}
          placeholderTextColor={palette.sub}
          style={[s.field, { backgroundColor: palette.wash, color: palette.ink }]}
          value={body}
        />
        {error !== null && (
          <Text accessibilityRole="alert" style={[s.help, { color: palette.amber }]}>
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: isSending, disabled: isDisabled }}
          disabled={isDisabled}
          onPress={() => void send()}
          style={({ pressed }) => [
            s.send,
            { backgroundColor: palette.blue, opacity: isDisabled ? 0.45 : pressed ? 0.72 : 1 },
          ]}
        >
          {isSending ? (
            <ActivityIndicator color={palette.onBlue} size="small" />
          ) : (
            <Text style={[s.sendText, { color: palette.onBlue }]}>{t("outboundSend")}</Text>
          )}
        </Pressable>
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingBottom: 18, gap: 12 },
  help: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20 },
  field: {
    minHeight: 110,
    maxHeight: 220,
    borderRadius: 14,
    padding: 14,
    fontFamily: fonts.body,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  send: { minHeight: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  sendText: { fontFamily: fonts.semibold, fontSize: 16 },
});
