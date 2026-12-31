import { useEffect, useState } from "react";
import { Alert, Keyboard, Pressable, Text, TextInput, View } from "react-native";
import type { components } from "../../../packages/sdk/src/openapi.ts";
import { t } from "../../operator/src/text.ts";
import type { DinghyApi } from "./api";
import { readableError } from "./common";
import { useCopy } from "./contact-parts";
import { Icon } from "./icon";
import { inboxStyles as screen } from "./inbox-styles";
import type { Palette } from "./theme";
import { roleLabel } from "./workspace-choices";

type Invite = components["schemas"]["PendingInvite"];

/** Only an owner can grant admin access. A server without mail returns a one-time link. */
export function Invitations({
  api,
  owner,
  canInvite,
  palette,
  busy,
  setBusy,
}: {
  api: Pick<DinghyApi, "invites" | "createInvite" | "revokeInvite">;
  owner: boolean;
  canInvite: boolean;
  palette: Palette;
  busy: boolean;
  setBusy(value: boolean): void;
}) {
  const [pending, setPending] = useState<Invite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Invite["role"]>("member");
  const [made, setMade] = useState<Awaited<ReturnType<DinghyApi["createInvite"]>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { copy, copied } = useCopy();
  useEffect(() => {
    let current = true;
    api.invites().then(
      ({ invites }) => {
        if (!current) return;
        setPending(invites);
        setLoading(false);
      },
      (failure) => {
        if (!current) return;
        setError(readableError(failure));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [api]);

  async function change(work: () => Promise<void>) {
    if (busy || loading) return;
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (failure) {
      setError(readableError(failure));
    } finally {
      setBusy(false);
    }
  }

  const create = () =>
    change(async () => {
      Keyboard.dismiss();
      const result = await api.createInvite(email.trim(), owner ? role : "member");
      setMade(result);
      setPending((rows) => [
        result.invite,
        ...rows.filter((row) => row.email !== result.invite.email),
      ]);
      setEmail("");
      setRole("member");
    });

  const revoke = (invite: Invite) => {
    Alert.alert(t("inviteRevokeTitle", { email: invite.email }), t("inviteRevokeText"), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("inviteRevokeYes"),
        style: "destructive",
        onPress: () =>
          void change(async () => {
            await api.revokeInvite(invite.id);
            setPending((rows) => rows.filter((row) => row.id !== invite.id));
            if (made?.invite.id === invite.id) setMade(null);
          }),
      },
    ]);
  };
  const hint = [screen.teamEmail, { color: palette.sub }];
  const title = [screen.formLabel, { color: palette.ink }];
  const blocked = busy || loading || email.trim() === "";
  return (
    <View style={[screen.sheetForm, { paddingHorizontal: 22, paddingTop: 6 }]}>
      {made ? (
        <>
          {made.link === null ? (
            <Text accessibilityRole="alert" style={title}>
              {t("inviteSentTitle")} · {made.invite.email} {t("inviteSentDays")}
            </Text>
          ) : (
            <>
              <Text style={title}>{t("inviteLink", { email: made.invite.email })}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => made.link && copy(made.link)}
                style={[screen.formButton, { backgroundColor: palette.ink }]}
              >
                <Text style={[screen.formButtonText, { color: palette.paper }]}>
                  {copied ? t("copied") : t("inviteLinkCopy")}
                </Text>
              </Pressable>
            </>
          )}
          {canInvite && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setMade(null)}
              style={screen.cancelButton}
            >
              <Text style={[screen.cancelButtonText, { color: palette.blue }]}>
                {t("inviteAnother")}
              </Text>
            </Pressable>
          )}
        </>
      ) : (
        canInvite && (
          <>
            <Text style={title}>{t("invitesTitle")}</Text>
            <TextInput
              accessibilityLabel={t("email")}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              keyboardType="email-address"
              maxLength={254}
              onChangeText={setEmail}
              placeholder={t("email")}
              placeholderTextColor={palette.sub}
              style={[
                screen.formInput,
                { color: palette.ink, borderColor: palette.line, backgroundColor: palette.wash },
              ]}
              value={email}
            />
            {owner && (
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={t("inviteRole")}
                style={[screen.presenceControl, { backgroundColor: palette.wash }]}
              >
                {(["member", "admin"] as const).map((value) => (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: role === value }}
                    disabled={busy}
                    onPress={() => setRole(value)}
                    style={[
                      screen.presenceChoice,
                      role === value && { backgroundColor: palette.sheet },
                    ]}
                  >
                    <Text
                      style={[
                        screen.presenceChoiceText,
                        { color: role === value ? palette.ink : palette.sub },
                      ]}
                    >
                      {roleLabel(value)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            <Text style={hint}>
              {t(owner && role === "admin" ? "inviteAdminHelp" : "inviteMemberHelp")}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={blocked}
              onPress={() => void create()}
              style={({ pressed }) => [
                screen.formButton,
                { backgroundColor: palette.ink, opacity: blocked ? 0.42 : pressed ? 0.72 : 1 },
              ]}
            >
              <Text style={[screen.formButtonText, { color: palette.paper }]}>
                {t(busy || loading ? "loading" : "inviteShort")}
              </Text>
            </Pressable>
          </>
        )
      )}
      {error && (
        <Text accessibilityRole="alert" style={[screen.formError, { color: palette.danger }]}>
          {error}
        </Text>
      )}
      {pending.length > 0 && <Text style={title}>{t("mobileInvitePending")}</Text>}
      {pending.map((invite) => (
        <View key={invite.id} style={[screen.replySettingRow, { borderBottomColor: palette.line }]}>
          <View style={screen.preferenceCopy}>
            <Text style={[screen.teamName, { color: palette.ink }]}>{invite.email}</Text>
            <Text style={hint}>
              {roleLabel(invite.role)} · {new Date(invite.expiresAt).toLocaleDateString()}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("inviteRevokeLabel", { email: invite.email })}
            disabled={busy}
            onPress={() => revoke(invite)}
            style={screen.deleteReply}
          >
            <Icon name="x" color={palette.danger} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
