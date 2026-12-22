import { useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { clockTime } from "../../operator/src/format.ts";
import { plural, t } from "../../operator/src/text.ts";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { MessageMarkdown } from "./message-markdown";
import type { Palette } from "./theme";
import type { ChangeRequest, SuggestedReply } from "./types";
import type { DraftOutcome, SuggestedReplies } from "./use-suggested-replies";

/** The server's limit on an "Ask to change" instruction. */
const INSTRUCTION_MAX_LENGTH = 500;
/** How long an Ask shows "Waiting" before it offers to ask again. Display only: no server limit. */
const STILL_WAITING_MS = 30_000;
/** The height, in points, that one of several suggestions shows before "Show all". */
const COMPACT_HEIGHT = 110;

type CardProps = {
  /** The conversation is open and replies are on. */
  canSend: boolean;
  onEdit(draft: SuggestedReply): void;
  palette: Palette;
  replies: SuggestedReplies;
  visitorName: string;
};

function CardButton({
  icon,
  isDisabled,
  isMain = false,
  label,
  onPress,
  palette,
}: {
  icon?: "pencil" | "send";
  isDisabled: boolean;
  isMain?: boolean;
  label: string;
  onPress(): void;
  palette: Palette;
}) {
  const color = isMain ? palette.onBlue : palette.blue;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      hitSlop={{ top: 3, bottom: 3 }}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        {
          backgroundColor: isMain ? palette.blue : palette.paper,
          opacity: isDisabled ? 0.5 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {icon !== undefined && <Icon color={color} name={icon} size={15} />}
      <Text style={[s.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** One of several is cut short, with a button for the rest, so nobody sends words they did not see. */
function DraftBody({
  body,
  isCompact,
  palette,
}: {
  body: string;
  isCompact: boolean;
  palette: Palette;
}) {
  const [height, setHeight] = useState(0);
  const [isOpen, setOpen] = useState(false);
  const isCut = isCompact && !isOpen && height > COMPACT_HEIGHT;
  return (
    <>
      <View style={isCut && s.cut}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)} style={s.whole}>
          <MessageMarkdown
            palette={palette}
            source={body}
            tone={{
              ink: palette.ink,
              link: palette.blue,
              quoteLine: palette.blue,
              quoteInk: palette.sub,
            }}
          />
        </View>
      </View>
      {isCut && (
        <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={s.more}>
          <Text style={[s.buttonText, { color: palette.blue }]}>{t("draftShowAll")}</Text>
        </Pressable>
      )}
    </>
  );
}

function useIsLate(since: string) {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const dueMs = Date.parse(since) + STILL_WAITING_MS - Date.now();
    setLate(dueMs <= 0);
    if (dueMs <= 0) return;
    const timer = setTimeout(() => setLate(true), dueMs);
    return () => clearTimeout(timer);
  }, [since]);
  return isLate;
}

/** While the bot writes a new one: Cancel, and Ask again after a while. */
function AskWaiting({
  draft,
  isBusy,
  onAskAgain,
  onCancel,
  palette,
  request,
}: {
  draft: SuggestedReply;
  isBusy: boolean;
  onAskAgain(): void;
  onCancel(): void;
  palette: Palette;
  request: ChangeRequest;
}) {
  const isLate = useIsLate(request.createdAt);
  return (
    <View accessibilityLiveRegion="polite" style={s.actions}>
      <Text style={[s.waiting, { color: palette.sub }]}>
        {t(isLate ? "draftAskStillWaiting" : "draftAskWaiting", { name: draft.authorName })}
      </Text>
      <CardButton isDisabled={isBusy} label={t("cancel")} onPress={onCancel} palette={palette} />
      {isLate && (
        <CardButton
          isDisabled={isBusy}
          label={t("draftAskAgain")}
          onPress={onAskAgain}
          palette={palette}
        />
      )}
    </View>
  );
}

function AskForm({
  draft,
  isBusy,
  onAsk,
  palette,
}: {
  draft: SuggestedReply;
  isBusy: boolean;
  onAsk(instruction: string): void;
  palette: Palette;
}) {
  const [instruction, setInstruction] = useState("");
  const wanted = instruction.trim();
  return (
    <View style={s.actions}>
      <TextInput
        accessibilityLabel={t("draftAskLabel", { name: draft.authorName })}
        maxLength={INSTRUCTION_MAX_LENGTH}
        onChangeText={setInstruction}
        onSubmitEditing={() => {
          if (wanted !== "" && !isBusy) onAsk(wanted);
        }}
        placeholder={t("draftAskPlaceholder")}
        placeholderTextColor={palette.sub}
        returnKeyType="send"
        style={[s.ask, { backgroundColor: palette.paper, color: palette.ink }]}
        value={instruction}
      />
      <CardButton
        isDisabled={isBusy || wanted === ""}
        label={t("draftAsk")}
        onPress={() => onAsk(wanted)}
        palette={palette}
      />
    </View>
  );
}

/** One suggested reply: who wrote it, that nobody else sees it, its text, and what to do with it. */
function DraftCard({
  canSend,
  draft,
  isCompact,
  onEdit,
  palette,
  replies,
  visitorName,
}: CardProps & { draft: SuggestedReply; isCompact: boolean }) {
  const [isBusy, setBusy] = useState(false);
  const isStale = draft.status === "stale";
  const run = async (work: Promise<DraftOutcome>) => {
    setBusy(true);
    const outcome = await work;
    setBusy(false);
    if (outcome === "gone") Alert.alert(t("mobileDraftGone"));
  };
  const send = () => void run(replies.send(draft));
  const { changeRequest } = draft;
  return (
    <View
      accessibilityLabel={t("draftLabel", { name: draft.authorName })}
      style={[s.card, { backgroundColor: palette.wash, borderColor: palette.line }]}
    >
      <View style={s.head}>
        <Icon color={palette.navy} name="bot" size={15} />
        <Text style={[s.author, { color: palette.ink }]}>
          {t("draftBy", { name: draft.authorName })}
        </Text>
        <Text style={[s.small, { color: palette.sub }]}>{clockTime(draft.createdAt)}</Text>
      </View>
      <Text style={[s.small, { color: isStale ? palette.amber : palette.sub }]}>
        {isStale ? t("draftStale") : t("draftPrivate", { name: visitorName })}
      </Text>
      {/* Session replay skips what this label is on. */}
      <View accessibilityLabel="ph-no-capture">
        <DraftBody body={draft.body} isCompact={isCompact} palette={palette} />
      </View>
      <View style={s.actions}>
        <CardButton
          isDisabled={isBusy}
          label={t("draftDiscard")}
          onPress={() => void run(replies.discard(draft))}
          palette={palette}
        />
        {canSend && (
          <>
            <CardButton
              icon="pencil"
              isDisabled={isBusy}
              label={t("draftEdit")}
              onPress={() => onEdit(draft)}
              palette={palette}
            />
            <CardButton
              icon="send"
              isDisabled={isBusy}
              isMain
              label={t("draftSend")}
              onPress={() =>
                isStale
                  ? Alert.alert(t("draftStaleAsk"), undefined, [
                      { text: t("cancel"), style: "cancel" },
                      { text: t("draftSendAnyway"), onPress: send },
                    ])
                  : send()
              }
              palette={palette}
            />
          </>
        )}
      </View>
      {canSend && changeRequest !== null && (
        <AskWaiting
          draft={draft}
          isBusy={isBusy}
          onAskAgain={() => void run(replies.askAgain(draft, changeRequest))}
          onCancel={() => void run(replies.cancelAsk(draft, changeRequest))}
          palette={palette}
          request={changeRequest}
        />
      )}
      {canSend && changeRequest === null && draft.canAskToChange && (
        <AskForm
          draft={draft}
          isBusy={isBusy}
          onAsk={(instruction) => void run(replies.ask(draft, instruction))}
          palette={palette}
        />
      )}
    </View>
  );
}

/**
 * The suggested replies under the newest message. Those that a newer message made stale stay folded
 * above the others.
 */
export function DraftCards(props: CardProps) {
  const [isOpen, setOpen] = useState(false);
  const { palette, visitorName } = props;
  const { drafts } = props.replies;
  const stale = drafts.filter((draft) => draft.status === "stale");
  const waiting = drafts.filter((draft) => draft.status !== "stale");
  if (drafts.length === 0) return null;
  return (
    <View style={s.cards}>
      {stale.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: isOpen }}
          onPress={() => setOpen((current) => !current)}
          style={[s.fold, { borderColor: palette.line }]}
        >
          <Icon color={palette.navy} name="bot" size={16} />
          <View style={s.foldCopy}>
            <Text style={[s.author, { color: palette.ink }]}>
              {plural(stale.length, "draftsOlderOne", "draftsOlder")}
            </Text>
            <Text style={[s.small, { color: palette.sub }]}>
              {t("draftsOlderWhy", { name: visitorName })}
            </Text>
          </View>
          <Icon color={palette.sub} name={isOpen ? "up" : "down"} size={16} />
        </Pressable>
      )}
      {isOpen &&
        stale.map((draft) => <DraftCard {...props} draft={draft} isCompact key={draft.id} />)}
      {waiting.map((draft) => (
        <DraftCard {...props} draft={draft} isCompact={waiting.length > 1} key={draft.id} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  cards: { gap: 10, paddingTop: 10 },
  card: {
    alignSelf: "flex-end",
    width: "94%",
    gap: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    padding: 12,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  author: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 13.5, lineHeight: 18 },
  small: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  cut: { height: COMPACT_HEIGHT, overflow: "hidden" },
  // Out of the cut box's flow, so its full height can be measured.
  whole: { flexShrink: 0 },
  more: { minHeight: 36, justifyContent: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  button: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 19,
    paddingHorizontal: 14,
  },
  buttonText: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19 },
  waiting: { flexGrow: 1, fontFamily: fonts.body, fontSize: 13.5, lineHeight: 18 },
  ask: {
    flex: 1,
    minWidth: 160,
    minHeight: 40,
    borderRadius: 20,
    paddingHorizontal: 14,
    fontFamily: fonts.body,
    fontSize: 14.5,
  },
  fold: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  foldCopy: { flex: 1 },
});
