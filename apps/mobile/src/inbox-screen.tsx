import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { BULK_MAX } from "../../../packages/widget/src/shared.ts";
import { aroundWords } from "../../operator/src/find.ts";
import { dayTime } from "../../operator/src/format.ts";
import { plural, t } from "../../operator/src/text.ts";
import { Harbor } from "../Harbor";
import type { PendingReply } from "../outbox";
import type { DinghyApi } from "./api";
import { Avatar, elapsedLabel, visitorName } from "./common";
import { fonts } from "./fonts";
import { tapFeedback } from "./haptics";
import { Icon } from "./icon";
import {
  type Group,
  INBOX_SCOPES,
  type InboxRow,
  type InboxScope,
  inboxRows,
  isInScope,
  isWaiting,
  rowTime,
} from "./inbox-groups";
import { inboxPaging, inboxPreview, SEARCH_MIN } from "./inbox-preview";
import { SelectionBar, SelectionHeader } from "./inbox-selection";
import { inboxStyles as screen } from "./inbox-styles";
import { labelTone } from "./labels";
import { ListMenu } from "./list-menu";
import { markedParts } from "./marked-text";
import { Sheet } from "./sheet";
import { useTabBarInset } from "./tab-bar-inset";
import { useHardwareBack } from "./tab-pane";
import { night, type Palette } from "./theme";
import type { Conversation, FoundConversation, Label, Me, Member, Session } from "./types";
import { useStableCallback } from "./use-stable-callback";
import { WorkspaceChoices } from "./workspace-choices";

const SEARCH_WAIT_MS = 250;

/** A search result's words, and how many of its messages hold them. */
type RowMatch = { words: string; count: number };

/** The server's answer for some words. `found` is null when the search failed, such as offline. */
type SearchAnswer = { words: string; found: FoundConversation[] | null };

/**
 * The server's answer for the search words, or null until it comes. A newer search makes an older
 * answer stale. After a failure the list stays on the conversations the phone has.
 */
function useServerSearch(api: DinghyApi, query: string): SearchAnswer | null {
  // Spaces count once, as in the filter of the conversations on the phone.
  const wanted = query.trim().replaceAll(/\s+/g, " ");
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  useEffect(() => {
    if (wanted.length < SEARCH_MIN) return;
    let active = true;
    const timer = setTimeout(() => {
      api.searchConversations(wanted).then(
        (found) => {
          if (active) setAnswer({ words: wanted, found });
        },
        () => {
          if (active) setAnswer({ words: wanted, found: null });
        },
      );
    }, SEARCH_WAIT_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, wanted]);
  return answer?.words === wanted ? answer : null;
}

function isLate(conversation: Conversation): boolean {
  return Date.now() - Date.parse(rowTime(conversation)) >= 10 * 60_000;
}

function lineColor(palette: Palette): string {
  return palette.paper === "#fdfefd" ? "#c8d4d4" : "#465965";
}

function normalized(value: string): string {
  return value.trim().replaceAll(/\s+/g, " ").toLocaleLowerCase();
}

function ownerLabel(conversation: Conversation, meId: string): string {
  if (conversation.assigneeOperatorId === null) return t("unassigned");
  if (conversation.assigneeOperatorId === meId) return t("mobileHarborYou");
  if (conversation.handler?.kind === "person") return conversation.handler.name;
  return t("handlerTeam");
}

/** A row's labels by name, and how many more it has. */
const ROW_LABELS_MAX = 2;

/** Memoized: the lists hand each row the same props until its conversation changes. */
const ConversationRow = memo(function ConversationRow({
  conversation,
  isOpened,
  isSelected,
  labels,
  meId,
  palette,
  match = null,
  onLongPress,
  onPress,
}: {
  conversation: Conversation;
  /** It is the one beside the list, on a tablet. */
  isOpened: boolean;
  /** Null while nothing is selected. */
  isSelected: boolean | null;
  labels: Label[];
  meId: string;
  palette: Palette;
  /** Set in the server's search results, which mark the words and mix in closed conversations. */
  match?: RowMatch | null;
  onLongPress?: ((conversation: Conversation) => void) | undefined;
  onPress(conversation: Conversation, match: RowMatch | null): void;
}) {
  const name = visitorName(conversation.visitor);
  const preview = inboxPreview(conversation.lastMessage);
  const marked =
    match === null ? null : { words: match.words, style: { backgroundColor: palette.mark } };
  const waits = isWaiting(conversation);
  const late = waits && isLate(conversation);
  const botHandoff = conversation.bot != null && conversation.handler?.kind !== "bot";
  const worn = labels.filter((label) => conversation.labelIds.includes(label.id));
  return (
    <Pressable
      accessibilityActions={
        onLongPress && isSelected === null
          ? [{ name: "longpress", label: t("selectConversation", { name }) }]
          : undefined
      }
      accessibilityRole={isSelected === null ? "button" : "checkbox"}
      accessibilityState={isSelected === null ? { selected: isOpened } : { checked: isSelected }}
      onAccessibilityAction={() => onLongPress?.(conversation)}
      onLongPress={onLongPress && (() => onLongPress(conversation))}
      onPress={() => onPress(conversation, match)}
      style={({ pressed }) => [
        screen.conversationRow,
        (pressed || isOpened) && { backgroundColor: palette.wash },
        isSelected === true && { backgroundColor: palette.tint },
      ]}
    >
      <View style={screen.avatarWrap}>
        {isSelected === true ? (
          <View style={[screen.rowCheck, { backgroundColor: palette.blue }]}>
            <Icon name="check" size={20} color={palette.onBlue} />
          </View>
        ) : (
          <Avatar
            name={name}
            picture={conversation.visitor.pictureUrl}
            size={40}
            palette={palette}
          />
        )}
        {conversation.unread && (
          <View
            accessibilityLabel={t("unread")}
            style={[
              screen.unreadDot,
              { backgroundColor: palette.blue, borderColor: palette.paper },
            ]}
          />
        )}
      </View>
      <View style={[screen.rowCopy, { borderBottomColor: lineColor(palette) }]}>
        <View style={screen.rowNameLine}>
          <Text numberOfLines={1} style={[screen.rowName, { color: palette.ink }]}>
            {markedParts(name, marked, "name")}
          </Text>
          <View style={screen.timeLine}>
            {waits && <Icon name="clock" size={14} color={late ? palette.amber : palette.sub} />}
            <Text style={[screen.rowTime, { color: late ? palette.amber : palette.sub }]}>
              {elapsedLabel(rowTime(conversation))}
            </Text>
          </View>
        </View>
        {preview !== null && (
          <Text numberOfLines={1} style={[screen.rowPreview, { color: palette.sub }]}>
            {match === null
              ? preview
              : markedParts(aroundWords(preview, match.words), marked, "preview")}
          </Text>
        )}
        <View style={screen.rowMetaLine}>
          <View style={screen.rowMetaItem}>
            <Icon name="person" size={14} color={palette.sub} />
            <Text numberOfLines={1} style={[screen.rowMeta, { color: palette.sub }]}>
              {ownerLabel(conversation, meId)}
            </Text>
          </View>
          {match !== null && match.count > 0 && (
            <Text style={[screen.rowMeta, { color: palette.sub }]}>
              {plural(match.count, "matchOne", "matchMany")}
            </Text>
          )}
          {match !== null && conversation.status === "closed" && (
            <Text style={[screen.rowMeta, { color: palette.sub }]}>{t("closed")}</Text>
          )}
          {conversation.snooze !== null && (
            <View style={screen.rowMetaItem}>
              <Icon name="clock" size={14} color={palette.sub} />
              <Text style={[screen.rowMeta, { color: palette.sub }]}>
                {conversation.snooze.until === null
                  ? t("snoozed")
                  : t("snoozedUntil", { time: dayTime(conversation.snooze.until) })}
              </Text>
            </View>
          )}
          {(conversation.hasReadyDraft || botHandoff) && (
            <View style={screen.rowMetaItem}>
              <Icon
                name={conversation.hasReadyDraft ? "bot" : "hand"}
                size={14}
                color={palette.navy}
              />
              <Text style={[screen.signal, { color: palette.navy }]}>
                {t(
                  conversation.hasReadyDraft ? "mobileHarborDraftReady" : "mobileHarborBotHandoff",
                )}
              </Text>
            </View>
          )}
          {worn.slice(0, ROW_LABELS_MAX).map((label) => {
            const tone = labelTone(palette, label.color);
            return (
              <Text
                key={label.id}
                numberOfLines={1}
                style={[screen.rowLabel, { backgroundColor: tone.soft, color: tone.ink }]}
              >
                {label.name}
              </Text>
            );
          })}
          {worn.length > ROW_LABELS_MAX && (
            <Text style={[screen.rowMeta, { color: palette.sub }]}>
              {`+${worn.length - ROW_LABELS_MAX}`}
            </Text>
          )}
        </View>
      </View>
    </Pressable>
  );
});

function WorkspaceHeader({
  isOffline,
  me,
  onAccount,
  onWorkspace,
  palette,
  session,
  waiting,
  waitingBy,
  elsewhere,
  onOpenWorkspaces,
  longestSince,
}: {
  isOffline: boolean;
  me: Me | null;
  onAccount(): void;
  onWorkspace(workspaceId: string): void;
  palette: Palette;
  session: Session;
  waiting: number;
  waitingBy: Record<string, number>;
  elsewhere: string | null;
  onOpenWorkspaces(): void;
  /** When the longest wait began, if the phone knows it. */
  longestSince: string | null;
}) {
  // A wait grows with no event.
  const [, setMinutes] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinutes((count) => count + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const currentId = session.workspace.id;
  const workspace = me?.workspaces.find((item) => item.workspaceId === currentId);
  const workspaceName = workspace?.name ?? session.workspace.name;
  // The name opens the switcher only when the operator has another workspace.
  const switches = me !== null && me.workspaces.length > 1;
  // This workspace's count is live; the others' load with the list.
  const waitingIn = { ...waitingBy, [currentId]: waiting };
  const face = (
    <>
      <Avatar
        kind="workspace"
        name={workspaceName}
        picture={workspace?.logoUrl ?? null}
        size={32}
        palette={palette}
      />
      <View style={screen.workspaceCopy}>
        <View style={screen.workspaceTitle}>
          <Text numberOfLines={1} style={[screen.workspaceName, { color: palette.coverInk }]}>
            {workspaceName}
          </Text>
          {switches && <Icon name="down" size={16} color={palette.coverSub} />}
        </View>
        {elsewhere && (
          <Text numberOfLines={2} style={[screen.workspaceAlert, { color: palette.danger }]}>
            {elsewhere}
          </Text>
        )}
      </View>
    </>
  );
  return (
    <View style={[screen.inboxCover, { backgroundColor: palette.cover }]}>
      <View pointerEvents="none" style={screen.harborArt}>
        <Harbor night={palette === night} shore={palette.paper} moving />
      </View>
      <View style={screen.workspaceLine}>
        {switches ? (
          <Pressable
            accessibilityLabel={
              elsewhere
                ? `${t("workspaceMenu", { name: workspaceName })}, ${elsewhere}`
                : t("workspaceMenu", { name: workspaceName })
            }
            accessibilityRole="button"
            onPress={() => {
              setSwitcherOpen(true);
              if (!isOffline) onOpenWorkspaces();
            }}
            style={({ pressed }) => [screen.workspaceButton, pressed && { opacity: 0.6 }]}
          >
            {face}
          </Pressable>
        ) : (
          <View style={screen.workspaceButton}>{face}</View>
        )}
        <Pressable
          accessibilityLabel={t("settings")}
          accessibilityRole="button"
          onPress={onAccount}
          style={screen.accountButton}
        >
          <Avatar
            name={me?.name ?? session.operator.name}
            picture={me?.pictureUrl ?? null}
            size={40}
            palette={palette}
          />
          <View
            style={[
              screen.accountStatus,
              {
                backgroundColor: isOffline || me?.away ? palette.sub : palette.green,
                borderColor: palette.cover,
              },
            ]}
          />
        </Pressable>
      </View>
      <View style={screen.inboxHero}>
        <Text style={[screen.inboxTitle, { color: palette.coverInk }]}>{t("inbox")}</Text>
        {!isOffline && (
          <View style={[screen.shiftPill, { backgroundColor: palette.cover }]}>
            <View
              style={[screen.shiftDot, { backgroundColor: me?.away ? palette.sub : palette.green }]}
            />
            <Text style={[screen.shiftText, { color: palette.coverSub }]}>
              <Text style={{ fontFamily: fonts.semibold, color: palette.coverInk }}>
                {me?.away ? t("statusAway") : t("statusAvailable")}
              </Text>
              {waiting > 0
                ? longestSince === null
                  ? t("mobileQueueCount", { count: waiting })
                  : t("mobileHarborQueue", { count: waiting, longest: elapsedLabel(longestSince) })
                : t(elsewhere ? "mobileQueueClearHere" : "mobileQueueClear")}
            </Text>
          </View>
        )}
      </View>
      {switches && (
        <Sheet
          onClose={() => setSwitcherOpen(false)}
          palette={palette}
          title={t("pageWorkspace")}
          visible={switcherOpen}
        >
          <ScrollView style={screen.settingsSheetScroll}>
            <WorkspaceChoices
              currentId={currentId}
              me={me}
              palette={palette}
              waitingBy={waitingIn}
              onPick={(workspaceId) => {
                setSwitcherOpen(false);
                onWorkspace(workspaceId);
              }}
            />
          </ScrollView>
        </Sheet>
      )}
    </View>
  );
}

const scopeLabels: Record<InboxScope, string> = {
  all: t("mobileHarborAllChats"),
  wait: t("sortWait"),
  mine: t("filterMine"),
  unassigned: t("unassigned"),
  closed: t("closed"),
};

function ScopeTabs({
  palette,
  scope,
  onScope,
}: {
  palette: Palette;
  scope: InboxScope;
  onScope(scope: InboxScope): void;
}) {
  return (
    <View
      style={[
        screen.scopeTabs,
        { backgroundColor: palette.paper, borderBottomColor: palette.line },
      ]}
    >
      {INBOX_SCOPES.map((value) => {
        if (value === "all" && (scope === "all" || scope === "wait")) {
          return (
            <ListMenu
              key={value}
              label={t("listSort")}
              palette={palette}
              side="start"
              options={[
                { value: "all", label: scopeLabels.all },
                { value: "wait", label: scopeLabels.wait },
              ]}
              value={scope}
              onChange={onScope}
              inboxTab
            />
          );
        }
        const selected = value === scope;
        return (
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            key={value}
            onPress={() => onScope(value)}
            style={screen.scopeTab}
          >
            <Text
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.2}
              numberOfLines={1}
              style={[screen.scopeLabel, { color: selected ? palette.ink : palette.sub }]}
            >
              {scopeLabels[value]}
            </Text>
            {selected && <View style={screen.scopeSelected} />}
          </Pressable>
        );
      })}
    </View>
  );
}

function sectionLabel(group: Group): string {
  return {
    needsReply: t("mobileHarborNeedsReply"),
    teammates: t("mobileHarborWithTeammates"),
    waiting: t("mobileHarborWaitingVisitor"),
    bot: t("mobileHarborBotHandling"),
    snoozed: t("snoozed"),
  }[group];
}

const GROUP_ICONS = {
  needsReply: "chat",
  teammates: "people",
  waiting: "chat",
  bot: "bot",
  snoozed: "clock",
} as const satisfies Record<Group, Parameters<typeof Icon>[0]["name"]>;

function SectionHeader({
  count,
  expanded,
  group,
  palette,
  onPress,
}: {
  count: number;
  expanded: boolean;
  group: Group;
  palette: Palette;
  onPress?(): void;
}) {
  const isMain = group === "needsReply";
  const content = (
    <>
      {!isMain && <Icon name={GROUP_ICONS[group]} size={20} color={palette.sub} />}
      <Text style={[isMain ? screen.sectionTitle : screen.foldTitle, { color: palette.ink }]}>
        {sectionLabel(group)}
      </Text>
      <Text style={[screen.sectionCount, { color: palette.sub, backgroundColor: palette.wash }]}>
        {count}
      </Text>
      {isMain ? (
        <Text style={[screen.sectionOrder, { color: palette.sub }]}>
          {t("mobileHarborOldestFirst")}
        </Text>
      ) : (
        <View style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}>
          <Icon name="next" size={18} color={palette.sub} />
        </View>
      )}
    </>
  );
  if (isMain) return <View style={screen.sectionHeader}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={[screen.foldHeader, { borderBottomColor: palette.line }]}
    >
      {content}
    </Pressable>
  );
}

/** One row of the list: a group's header, or a conversation with the words that found it. */
type ListRow = InboxRow | { kind: "found"; conversation: Conversation; match: RowMatch | null };

const NOTHING_SELECTED: ReadonlySet<string> = new Set();

const rowKey = (row: ListRow) => (row.kind === "header" ? row.group : row.conversation.id);

export function InboxScreen({
  api,
  bottomInset,
  canDelete,
  canWrite,
  conversations,
  knownConversation,
  hasInbox,
  hasMore,
  labels,
  loadingMore,
  members,
  onError,
  onMore,
  openedId,
  scope,
  onScope,
  isOffline,
  loading,
  me,
  meId,
  palette,
  pending,
  query,
  onClearSearch,
  session,
  waiting,
  waitingBy,
  elsewhere,
  onOpenWorkspaces,
  onAccount,
  onBulk,
  onRefresh,
  onOpen,
  onOpenPending,
  onWorkspace,
}: {
  api: DinghyApi;
  bottomInset: number;
  canDelete: boolean;
  /** False in a read-only or suspended workspace. */
  canWrite: boolean;
  conversations: Conversation[];
  knownConversation(id: string): Conversation | undefined;
  hasInbox: boolean;
  hasMore: boolean;
  labels: Label[];
  loadingMore: boolean;
  members: Member[];
  onError(failure: unknown): void;
  onMore(): void;
  /** The conversation beside the list, on a tablet. */
  openedId: string | null;
  scope: InboxScope;
  onScope(scope: InboxScope): void;
  isOffline: boolean;
  loading: boolean;
  me: Me | null;
  meId: string;
  palette: Palette;
  pending: PendingReply[];
  query: string;
  onClearSearch(): void;
  session: Session;
  waiting: number;
  /** Each workspace's waiting count, for the switcher. */
  waitingBy: Record<string, number>;
  elsewhere: string | null;
  onOpenWorkspaces(): void;
  onAccount(): void;
  onBulk: Parameters<typeof SelectionBar>[0]["onBulk"];
  onRefresh(): Promise<void>;
  /** `find` holds the search's words, when the search found the conversation by its messages. */
  onOpen(conversation: Conversation, find?: { words: string }): void;
  onOpenPending(conversationId: string): void;
  onWorkspace(workspaceId: string): void;
}) {
  const dockInset = useTabBarInset();
  const [refreshing, setRefreshing] = useState(false);
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState<Record<Group, boolean>>({
    needsReply: true,
    teammates: false,
    waiting: false,
    bot: false,
    snoozed: false,
  });
  const rows = useMemo(
    () => inboxRows(conversations, scope, meId, expanded),
    [conversations, expanded, meId, scope],
  );
  // The server counts the whole workspace. Only claim a longest wait when all waits are here.
  const [first, second] = rows;
  const longestSince =
    first?.kind === "header" &&
    first.group === "needsReply" &&
    first.count === waiting &&
    second?.kind === "conversation"
      ? rowTime(second.conversation)
      : null;
  const pendingByConversation = pending.filter(
    (reply, index) =>
      pending.findIndex((other) => other.conversationId === reply.conversationId) === index,
  );
  const wanted = normalized(query);
  const isSearching = wanted.length > 0;
  const answer = useServerSearch(api, query);
  const awaitingServer = wanted.length >= SEARCH_MIN && answer === null;
  // The conversations on the phone match at once. The server's answer, with message text and
  // closed conversations, takes their place when it comes.
  const found = useMemo((): ListRow[] => {
    if (!wanted) return [];
    const server = answer?.found ?? null;
    if (answer !== null && server !== null) {
      return server
        .filter((conversation) => isInScope(conversation, scope, meId))
        .map((conversation) => ({
          kind: "found",
          conversation,
          match: { words: answer.words, count: conversation.matchCount },
        }));
    }
    return conversations
      .filter((conversation) => {
        const fields = [
          visitorName(conversation.visitor),
          conversation.visitor.email,
          conversation.subject,
          inboxPreview(conversation.lastMessage),
          conversation.lastMessage?.body,
        ];
        return (
          isInScope(conversation, scope, meId) && normalized(fields.join(" ")).includes(wanted)
        );
      })
      .map((conversation) => ({ kind: "found", conversation, match: null }));
  }, [answer, conversations, meId, scope, wanted]);
  const paging = inboxPaging(wanted, hasMore, isOffline, scope);

  const [selectedIds, setSelectedIds] = useState(NOTHING_SELECTED);
  // A selected conversation that left the list, such as one that a teammate closed, does not count.
  const selected = useMemo(
    () =>
      isSearching || selectedIds.size === 0
        ? []
        : conversations.filter(
            (conversation) =>
              selectedIds.has(conversation.id) && isInScope(conversation, scope, meId),
          ),
    [conversations, isSearching, meId, scope, selectedIds],
  );
  const isSelecting = selected.length > 0;
  const clearSelection = () => setSelectedIds(NOTHING_SELECTED);
  useHardwareBack(clearSelection, isSelecting);

  const toggle = useStableCallback((conversation: Conversation) => {
    const next = new Set(selected.map((one) => one.id));
    if (!next.delete(conversation.id) && next.size < BULK_MAX) next.add(conversation.id);
    setSelectedIds(next);
  });
  const select = useStableCallback((conversation: Conversation) => {
    tapFeedback();
    toggle(conversation);
  });
  const press = useStableCallback((conversation: Conversation, match: RowMatch | null) => {
    if (isSelecting) return toggle(conversation);
    onOpen(conversation, match !== null && match.count > 0 ? { words: match.words } : undefined);
  });

  const renderRow = useCallback(
    ({ item }: { item: ListRow }) => {
      if (item.kind === "header") {
        return (
          <SectionHeader
            count={item.count}
            expanded={item.isExpanded}
            group={item.group}
            onPress={() =>
              setExpanded((current) => ({ ...current, [item.group]: !current[item.group] }))
            }
            palette={palette}
          />
        );
      }
      const { conversation } = item;
      return (
        <ConversationRow
          conversation={conversation}
          isOpened={conversation.id === openedId}
          isSelected={isSelecting ? selectedIds.has(conversation.id) : null}
          labels={labels}
          match={item.kind === "found" ? item.match : null}
          meId={meId}
          onLongPress={item.kind === "found" ? undefined : select}
          onPress={press}
          palette={palette}
        />
      );
    },
    [isSelecting, labels, meId, openedId, palette, press, select, selectedIds],
  );

  async function pullToRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  const header = (
    <>
      {paging.notice && (
        <Text style={[screen.pageNote, { color: palette.sub }]}>
          {t(paging.notice, { count: conversations.length })}
        </Text>
      )}
      {!isSearching && pendingByConversation.length > 0 && (
        <View style={[screen.savedReplies, { borderBottomColor: palette.line }]}>
          <Text style={[screen.savedTitle, { color: palette.ink }]}>
            {t("mobileUnsentReplies")}
          </Text>
          {pendingByConversation.map((reply) => {
            const conversation = knownConversation(reply.conversationId);
            return (
              <Pressable
                key={reply.conversationId}
                onPress={() => onOpenPending(reply.conversationId)}
                style={[screen.savedRow, { backgroundColor: palette.wash }]}
              >
                <Icon name="clock" size={17} color={palette.amber} />
                <View style={screen.savedCopy}>
                  <Text numberOfLines={1} style={[screen.savedName, { color: palette.ink }]}>
                    {conversation
                      ? visitorName(conversation.visitor)
                      : t("mobileSavedReplyConversation")}
                  </Text>
                  <Text numberOfLines={1} style={[screen.savedBody, { color: palette.sub }]}>
                    {reply.body}
                  </Text>
                </View>
                <Icon name="next" size={17} color={palette.sub} />
              </Pressable>
            );
          })}
        </View>
      )}
      {found.length > 0 && (
        <Text style={[screen.resultHeading, { color: palette.ink }]}>
          {t("mobileHarborConversations")}
        </Text>
      )}
    </>
  );

  const isLoading = (loading && !refreshing && conversations.length === 0) || awaitingServer;
  const empty =
    isOffline && !hasInbox ? (
      <View style={screen.listEmpty}>
        <Text style={[screen.emptyCopy, { color: palette.sub }]}>{t("mobileInboxOffline")}</Text>
      </View>
    ) : isLoading ? (
      <ActivityIndicator color={palette.blue} style={screen.loading} />
    ) : (
      <EmptyList
        action={
          isSearching
            ? { label: t("clearSearch"), run: onClearSearch }
            : scope === "all"
              ? null
              : { label: t("resetFilter"), run: () => onScope("all") }
        }
        hint={t(
          isSearching ? "noMatchSearchTry" : scope === "closed" ? "closedHint" : "nothingOpenHint",
        )}
        palette={palette}
        title={
          isSearching
            ? t("noMatchSearch", { query: query.trim() })
            : t(scope === "closed" ? "noClosed" : "nothingOpen")
        }
      />
    );

  return (
    <View
      style={{ flex: 1, backgroundColor: palette.paper }}
      onLayout={({ nativeEvent }) => setCompact(nativeEvent.layout.height < 320)}
    >
      {!compact && (
        <WorkspaceHeader
          isOffline={isOffline}
          longestSince={longestSince}
          me={me}
          onAccount={onAccount}
          onWorkspace={onWorkspace}
          palette={palette}
          session={session}
          waiting={waiting}
          waitingBy={waitingBy}
          elsewhere={elsewhere}
          onOpenWorkspaces={onOpenWorkspaces}
        />
      )}
      {isSelecting ? (
        <SelectionHeader count={selected.length} onClear={clearSelection} palette={palette} />
      ) : (
        <ScopeTabs onScope={onScope} palette={palette} scope={scope} />
      )}
      <FlatList
        alwaysBounceVertical
        contentContainerStyle={[
          screen.inboxContent,
          { paddingBottom: 16 + (isSelecting ? 0 : dockInset) },
        ]}
        data={isSearching ? found : rows}
        key={scope}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        keyExtractor={rowKey}
        ListEmptyComponent={empty}
        ListFooterComponent={
          paging.more ? (
            <Pressable
              accessibilityLabel={t("loadMore")}
              accessibilityRole="button"
              accessibilityState={{ busy: loadingMore, disabled: loadingMore }}
              disabled={loadingMore}
              onPress={onMore}
              style={[screen.emptyAction, screen.more, { borderColor: palette.line }]}
            >
              {loadingMore ? (
                <ActivityIndicator color={palette.blue} />
              ) : (
                <Text style={[screen.emptyActionText, { color: palette.ink }]}>
                  {t("loadMore")}
                </Text>
              )}
            </Pressable>
          ) : undefined
        }
        ListHeaderComponent={header}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={pullToRefresh}
            tintColor={palette.blue}
          />
        }
        renderItem={renderRow}
        scrollIndicatorInsets={{ bottom: isSelecting ? 0 : dockInset }}
        style={{ flex: 1 }}
      />
      {isSelecting && (
        <SelectionBar
          bottomInset={bottomInset}
          canDelete={canDelete}
          canWrite={canWrite}
          dockInset={dockInset}
          labels={labels}
          meId={meId}
          members={members}
          onBulk={onBulk}
          onDone={() => {
            clearSelection();
            void onRefresh();
          }}
          onError={onError}
          palette={palette}
          selected={selected}
        />
      )}
    </View>
  );
}

function EmptyList({
  action,
  hint,
  palette,
  title,
}: {
  action: { label: string; run(): void } | null;
  hint: string;
  palette: Palette;
  title: string;
}) {
  return (
    <View style={screen.listEmpty}>
      <Image source={require("../assets/boat.png")} style={screen.emptyBoat} />
      <Text style={[screen.emptyTitle, { color: palette.ink }]}>{title}</Text>
      <Text style={[screen.emptyCopy, { color: palette.sub }]}>{hint}</Text>
      {action && (
        <Pressable
          accessibilityRole="button"
          onPress={action.run}
          style={[screen.emptyAction, { borderColor: palette.line }]}
        >
          <Text style={[screen.emptyActionText, { color: palette.ink }]}>{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}
