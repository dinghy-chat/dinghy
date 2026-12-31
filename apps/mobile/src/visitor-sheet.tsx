import { useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { plural, t } from "../../operator/src/text.ts";
import { Harbor } from "../Harbor";
import type { DinghyApi } from "./api";
import { Avatar, SheetCloseButton } from "./common";
import { conversationPreview, countryName, firstRows } from "./contact-logic";
import { CopiedToast, useCopy } from "./contact-parts";
import { ConversationList, otherConversations } from "./contact-view";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { night, type Palette } from "./theme";
import type { Conversation, Member } from "./types";
import { type VisitorSection, visitorAttributes, visitorText } from "./visitor-details";

type ContactDetail = Awaited<ReturnType<DinghyApi["contact"]>>;

/** Attributes that show before "Show all", so the activity and the note stay within reach. */
const ATTRIBUTES_FIRST = 8;

export function VisitorDetails({
  conversation,
  detail,
  failure,
  meId,
  members,
  name,
  onClose,
  onOpenConversation,
  onRetry,
  palette,
  pinnedDetails,
}: {
  conversation: Conversation;
  detail: ContactDetail | null;
  failure: string | null;
  meId: string;
  members: Member[];
  name: string;
  onClose(): void;
  onOpenConversation(conversationId: string): void;
  onRetry(): void;
  palette: Palette;
  pinnedDetails: string[];
}) {
  const [showsAll, setShowsAll] = useState(false);
  const visitorId = conversation.visitor.id;
  const { copy, copied } = useCopy();
  const assignee = members.find((member) => member.id === conversation.assigneeOperatorId);
  const assignment = conversation.assigneeOperatorId
    ? conversation.assigneeOperatorId === meId
      ? t("you")
      : (assignee?.name ?? t("aTeammate"))
    : t("unassigned");
  const formatDate = (date?: string | null) =>
    date
      ? new Date(date).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;
  const { email } = conversation.visitor;
  const activity = [
    [t("userIdTitle"), detail?.userId],
    [t("colCompany"), detail?.company],
    [t("countryLabel"), detail?.country ? countryName(detail.country) : null],
    [t("businessHoursZone"), detail?.timeZone],
    [t("deviceLabel"), detail?.device],
    [t("contactFirstSeen"), formatDate(detail?.createdAt)],
    [t("sortLastSeen"), formatDate(detail?.lastSeenAt)],
    [t("mobileLastPage"), detail?.lastPage],
    [t("contactConversations"), detail?.conversationCount.toString()],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));
  const attributes = visitorAttributes(detail?.attributes ?? null, pinnedDetails);
  const first = firstRows(attributes, ATTRIBUTES_FIRST);
  const sections: VisitorSection[] = [
    {
      title: t("mobileVisitorConversation"),
      rows: [
        [t("mobileConversationStatus"), t(conversation.status)],
        [t("mobileConversationAssignment"), assignment],
      ],
    },
  ];
  if (attributes.length)
    sections.push({
      title: t("contactDataAttributes"),
      rows: attributes.map(({ key, value }) => [key, value]),
    });
  if (activity.length) sections.push({ title: t("mobileVisitorActivity"), rows: activity });
  const others = detail ? otherConversations(detail, conversation.id) : [];
  const share = () => {
    const chats = others.map((chat) =>
      [
        t(chat.status),
        "signedIn" in chat && !chat.signedIn ? t("contactNotSignedIn") : null,
        formatDate(chat.updatedAt),
        chat.assigneeName,
        t(chat.messageCount === 1 ? "contactMessagesOne" : "contactMessagesMany", {
          count: chat.messageCount,
        }),
        conversationPreview(chat),
      ]
        .filter(Boolean)
        .join(" · "),
    );
    const message = visitorText(name, email, sections, detail?.note ?? null, chats);
    void Share.share({ message }).catch(() => Alert.alert(t("mobileExportFailed")));
  };
  const exportPage = () => {
    if (!detail?.note && !others.length) return share();
    const warning = detail?.note
      ? others.length
        ? "mobileExportWarning"
        : "mobileExportNote"
      : "mobileExportChats";
    Alert.alert(t("mobileExportConfirm"), t(warning), [
      { text: t("cancel"), style: "cancel" },
      { text: t("mobileInstallShare"), onPress: share },
    ]);
  };
  const canShare = detail !== null || !visitorId;
  return (
    <>
      <View style={[s.sky, { backgroundColor: palette.cover }]}>
        <View style={s.harbor}>
          <Harbor night={palette === night} shore={palette.sheet} />
        </View>
        <View style={s.actions}>
          <Pressable
            accessibilityLabel={t("mobileExportVisitor")}
            accessibilityRole="button"
            disabled={!canShare}
            onPress={exportPage}
            style={({ pressed }) => [s.share, { opacity: !canShare ? 0.4 : pressed ? 0.65 : 1 }]}
          >
            <View style={[s.disc, { backgroundColor: palette.wash }]}>
              <Icon name="share" size={18} color={palette.ink} />
            </View>
          </Pressable>
          <SheetCloseButton label={t("mobileDismiss")} onPress={onClose} palette={palette} />
        </View>
      </View>
      <View style={[s.portrait, { borderColor: palette.sheet }]}>
        <Avatar name={name} picture={conversation.visitor.pictureUrl} size={54} palette={palette} />
      </View>
      <ScrollView style={s.scroll} contentContainerStyle={s.body}>
        {!conversation.visitor.name && !email ? (
          <Text style={[s.name, { color: palette.ink }]}>{name}</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${name === email ? t("mobileCopyEmail") : t("copyValue", { name: t("nameLabel") })}, ${name}`}
            onPress={() => copy(name)}
            style={({ pressed }) => [s.identity, pressed && s.pressed]}
          >
            <Text style={[s.name, { color: palette.ink }]}>{name}</Text>
            <Icon name="copy" size={16} color={palette.sub} />
          </Pressable>
        )}
        {email && email !== name ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t("mobileCopyEmail")}, ${email}`}
            onPress={() => copy(email)}
            style={({ pressed }) => [s.identity, pressed && s.pressed]}
          >
            <Text style={[s.email, { color: palette.sub }]}>{email}</Text>
            <Icon name="copy" size={16} color={palette.sub} />
          </Pressable>
        ) : (
          !email && <Text style={[s.email, { color: palette.sub }]}>{t("mobileNoEmail")}</Text>
        )}
        {sections.map(({ title, rows }) => {
          const isCut = title === t("contactDataAttributes") && first.length < rows.length;
          return (
            <View key={title}>
              <Text accessibilityRole="header" style={[s.title, { color: palette.ink }]}>
                {title}
              </Text>
              <View style={[s.group, { backgroundColor: palette.wash }]}>
                {(isCut && !showsAll ? rows.slice(0, first.length) : rows).map(
                  ([key, value], index) => (
                    <Pressable
                      key={key}
                      accessibilityRole="button"
                      accessibilityLabel={`${key}, ${value}`}
                      accessibilityHint={t("copyValue", { name: key })}
                      onPress={() => copy(value)}
                      style={({ pressed }) => [
                        s.row,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: palette.line,
                        },
                        pressed && s.pressed,
                      ]}
                    >
                      <Text style={[s.key, { color: palette.sub }]}>{key}</Text>
                      <Text style={[s.value, { color: palette.ink }]}>{value}</Text>
                      <Icon name="copy" size={15} color={palette.sub} />
                    </Pressable>
                  ),
                )}
                {isCut && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showsAll }}
                    onPress={() => setShowsAll(!showsAll)}
                    style={({ pressed }) => [
                      s.row,
                      { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line },
                      pressed && s.pressed,
                    ]}
                  >
                    <Text style={[s.showAll, { color: palette.blue }]}>
                      {showsAll ? t("pagesFewer") : t("pagesAll", { count: rows.length })}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          );
        })}
        {detail?.note && (
          <View style={[s.note, { backgroundColor: palette.note }]}>
            <Text style={{ fontFamily: fonts.semibold, color: palette.noteInk }}>
              {t("mobilePrivateNote")}
            </Text>
            <Text selectable style={{ fontFamily: fonts.body, color: palette.noteInk }}>
              {detail.note}
            </Text>
          </View>
        )}
        {others.length > 0 && (
          <>
            <Text style={[s.title, { color: palette.ink }]}>
              {plural(
                others.length,
                "contactOtherConversationsOne",
                "contactOtherConversationsMany",
              )}
            </Text>
            <ConversationList
              conversations={others}
              onOpen={(other) => onOpenConversation(other.id)}
              palette={palette}
            />
          </>
        )}
        {!detail && visitorId !== "" && (
          <View style={s.feedback}>
            <Text accessibilityLiveRegion="polite" style={{ color: palette.sub }}>
              {failure ?? t("loading")}
            </Text>
            {failure && (
              <Pressable accessibilityRole="button" onPress={onRetry} style={s.retry}>
                <Text style={{ color: palette.blue }}>{t("mobileRetry")}</Text>
              </Pressable>
            )}
          </View>
        )}
      </ScrollView>
      <CopiedToast palette={palette} visible={copied} />
    </>
  );
}

const s = StyleSheet.create({
  sky: { height: 126, paddingTop: 22 },
  harbor: { position: "absolute", bottom: 0, left: 0, right: 0, height: 104 },
  actions: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 12 },
  share: { width: 44, height: 44, justifyContent: "center", alignItems: "center" },
  disc: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  portrait: {
    marginTop: -33,
    marginLeft: 18,
    width: 60,
    height: 60,
    borderWidth: 3,
    borderRadius: 30,
  },
  scroll: { flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingBottom: 16 },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    gap: 8,
    alignSelf: "flex-start",
  },
  name: {
    flexShrink: 1,
    fontFamily: fonts.display,
    fontSize: 27,
    lineHeight: 32,
    letterSpacing: -0.7,
  },
  email: { flexShrink: 1, fontFamily: fonts.body, fontSize: 16, lineHeight: 21 },
  pressed: { opacity: 0.55 },
  title: { fontFamily: fonts.semibold, fontSize: 17, marginTop: 18, marginBottom: 9 },
  group: { borderRadius: 16, paddingHorizontal: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 44, paddingVertical: 10 },
  key: { flex: 1, fontFamily: fonts.body, fontSize: 14, lineHeight: 19 },
  value: { flex: 1.75, fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, textAlign: "right" },
  showAll: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20 },
  note: { marginTop: 18, padding: 14, gap: 6, borderRadius: 16 },
  feedback: { paddingVertical: 12 },
  retry: { minHeight: 44, justifyContent: "center" },
});
