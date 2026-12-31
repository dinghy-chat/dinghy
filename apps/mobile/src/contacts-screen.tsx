import { type ComponentRef, memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { components } from "../../../packages/sdk/src/openapi.ts";
import { fromTool } from "../../operator/src/import-tools.ts";
import { flag } from "../../operator/src/place.ts";
import { t } from "../../operator/src/text.ts";
import { Avatar, elapsedLabel, readableError, visitorName } from "./common";
import { countryName, detailRows } from "./contact-logic";
import type { PinDetail } from "./contact-parts";
import { type ContactsApi, ContactView, ScreenError } from "./contact-view";
import { fonts } from "./fonts";
import { Icon } from "./icon";
import { ListMenu } from "./list-menu";
import { NativeSearchField, nativeSearchFieldAvailable } from "./native-tab-bar";
import { usePinnedHeaderLayout } from "./pinned-header";
import { SceneHeader } from "./scene-header";
import { Sheet } from "./sheet";
import { useTabBarInset } from "./tab-bar-inset";
import { useRefreshOnReturn } from "./tab-pane";
import { night, type Palette } from "./theme";

type ImportedContact = components["schemas"]["ImportedContact"];
type Contact = components["schemas"]["Contact"] | ImportedContact;
type ContactPage = { contacts: Contact[]; next: string | null };
type ContactFilter = "chatted" | "everyone" | "imported";
type ContactSort = "lastSeen" | "firstSeen";

/**
 * The list's count, honest about pages: with more to load, the total is not known, so it reads
 * "50+". While a search runs, it counts matches.
 */
function countLine(page: ContactPage, filter: ContactFilter, query: string): string {
  const shown = page.contacts.length;
  const count = page.next === null ? String(shown) : `${shown}+`;
  const one = shown === 1 && page.next === null;
  if (query) return t(one ? "mobileContactsMatchOne" : "mobileContactsMatchMany", { count });
  if (filter === "imported") return t("contactsImported");
  if (filter === "chatted")
    return t(one ? "mobileContactsChattedOne" : "mobileContactsChattedMany", { count });
  return t(one ? "mobileContactsAllOne" : "mobileContactsAllMany", { count });
}

function importedName(contact: ImportedContact) {
  return contact.name ?? contact.email ?? t("importedContact");
}

/** These contacts have no visitor ID. Only the imported profile and earlier chats exist. */
function ImportedDetails({
  contact,
  palette,
  pinnedDetails,
  url,
}: {
  contact: ImportedContact;
  palette: Palette;
  pinnedDetails: string[];
  url: string;
}) {
  const name = importedName(contact);
  const from = fromTool(contact.source);
  const details = detailRows(
    { userId: contact.appUserId, attributes: contact.attributes, pageContext: null },
    pinnedDetails,
  );
  return (
    <ScrollView contentContainerStyle={s.imported}>
      <Text selectable style={[s.contactName, { color: palette.ink }]}>
        {name}
      </Text>
      {contact.email !== null && contact.email !== name && (
        <Text selectable style={[s.contactEmail, { color: palette.ink }]}>
          {contact.email}
        </Text>
      )}
      <Text style={[s.meta, { color: palette.sub }]}>
        {[from ? t(from) : contact.source, new Date(contact.createdAt).toLocaleDateString()].join(
          " · ",
        )}
      </Text>
      <Text style={[s.meta, { color: palette.sub }]}>{t("importedNotVisited")}</Text>
      {details.map(({ key, value, userId }) => (
        <View key={userId ? "id" : `attribute-${key}`} style={s.importedDetail}>
          <Text style={[s.meta, { color: palette.sub }]}>{userId ? t("userIdTitle") : key}</Text>
          <Text selectable style={[s.contactEmail, { color: palette.ink }]}>
            {value}
          </Text>
        </View>
      ))}
      <Pressable
        accessibilityRole="link"
        style={s.textButton}
        onPress={() => void Linking.openURL(url).catch(() => Alert.alert(t("mobileBrowserFailed")))}
      >
        <Text style={[s.moreText, { color: palette.blue }]}>{t("mobileOnWeb")}</Text>
      </Pressable>
    </ScrollView>
  );
}

function ContactSearch({
  imported,
  onChange,
  palette,
  query,
}: {
  imported: boolean;
  onChange(value: string): void;
  palette: Palette;
  query: string;
}) {
  const hint = t(imported ? "contactsImportedSearch" : "contactsSearchPlaceholder");
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const clear = () => {
    onChange("");
    input.current?.focus();
  };
  if (nativeSearchFieldAvailable) {
    return (
      <View style={s.searchPosition}>
        <NativeSearchField
          dark={palette === night}
          label={t("contactsSearch")}
          placeholder={hint}
          query={query}
          onQuery={onChange}
        />
      </View>
    );
  }
  return (
    <View style={[s.searchPosition, s.search, { backgroundColor: palette.wash }]}>
      <Icon name="search" size={18} color={palette.sub} />
      <TextInput
        ref={input}
        accessibilityLabel={t("contactsSearch")}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        onChangeText={onChange}
        accessibilityHint={hint}
        placeholder={imported ? hint : t("contactsSearch")}
        placeholderTextColor={palette.sub}
        returnKeyType="search"
        style={[s.searchInput, { color: palette.ink }]}
        value={query}
      />
      {Platform.OS !== "ios" && query.length > 0 && (
        <Pressable
          accessibilityLabel={t("clearSearch")}
          accessibilityRole="button"
          hitSlop={6}
          onPress={clear}
          style={s.clearSearch}
        >
          <Icon name="x" size={15} color={palette.sub} />
        </Pressable>
      )}
    </View>
  );
}

function contactMeta(contact: Contact) {
  if ("source" in contact) {
    const from = fromTool(contact.source);
    return [from ? t(from) : contact.source, t("importedNotVisited")];
  }
  const place = contact.country ? `${flag(contact.country)} ${countryName(contact.country)}` : null;
  const chats = t(contact.conversationCount === 1 ? "mobileChatOne" : "mobileChatMany", {
    count: contact.conversationCount,
  });
  return [contact.company, place, chats].filter((part): part is string => Boolean(part));
}

const ContactRow = memo(function ContactRow({
  contact,
  onOpen,
  palette,
}: {
  contact: Contact;
  onOpen(contact: Contact): void;
  palette: Palette;
}) {
  const imported = "source" in contact;
  const name = imported ? importedName(contact) : visitorName(contact);
  const blocked = !imported && contact.blocked;
  const seen = imported ? contact.createdAt : contact.lastSeenAt;
  const meta = contactMeta(contact);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, blocked ? t("contactBlocked") : null, ...meta]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={t("mobileOpenVisitorDetails", { name })}
      onPress={() => {
        Keyboard.dismiss();
        onOpen(contact);
      }}
      style={({ pressed }) => [
        s.contactRow,
        { backgroundColor: pressed ? palette.wash : palette.paper },
      ]}
    >
      <Avatar name={name} palette={palette} size={42} />
      <View style={s.contactCopy}>
        <View style={s.rowTop}>
          <Text numberOfLines={1} style={[s.contactName, { color: palette.ink }]}>
            {name}
          </Text>
          {seen !== null && (
            <Text style={[s.contactTime, { color: palette.sub }]}>{elapsedLabel(seen)}</Text>
          )}
        </View>
        {contact.email !== null && contact.email !== name && (
          <Text numberOfLines={1} style={[s.contactEmail, { color: palette.sub }]}>
            {contact.email}
          </Text>
        )}
        <Text numberOfLines={1} style={[s.meta, { color: palette.sub }]}>
          {blocked && <Text style={{ color: palette.amber }}>{`${t("contactBlocked")} · `}</Text>}
          {meta.join(" · ")}
        </Text>
      </View>
      <View style={[s.rowDivider, { backgroundColor: palette.line }]} />
    </Pressable>
  );
});

const NO_CONTACTS: Contact[] = [];
const contactKey = (contact: Contact) => contact.id;

export function ContactsList({
  api,
  keyboardVisible,
  onQuery,
  query: typed,
  onOpen,
  palette,
  pinnedDetails,
}: {
  keyboardVisible: boolean;
  api: ContactsApi;
  onQuery(value: string): void;
  query: string;
  onOpen(id: string): void;
  palette: Palette;
  pinnedDetails: string[];
}) {
  const { hasLargeText, hideScene } = usePinnedHeaderLayout();
  const dockInset = useTabBarInset();
  const [query, setQuery] = useState(typed.trim());
  const [sort, setSort] = useState<ContactSort>("lastSeen");
  const [filter, setFilter] = useState<ContactFilter>("chatted");
  const imported = filter === "imported";
  const [opened, setOpened] = useState<ImportedContact | null>(null);
  const [page, setPage] = useState<ContactPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const listRequest = useRef(0);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 350);
    return () => clearTimeout(timer);
  }, [typed]);

  const loadPage = useCallback(
    (before: string | null) =>
      filter === "imported"
        ? api.importedContacts(query, before)
        : api.contacts({ q: query, sort, before, hasChatted: filter === "chatted" }),
    [api, filter, query, sort],
  );

  useEffect(() => {
    void reload;
    const request = ++listRequest.current;
    setMoreBusy(false);
    setLoading(true);
    setError("");
    setMoreError("");
    void loadPage(null)
      .then((answer) => {
        if (request === listRequest.current) setPage(answer);
      })
      .catch((failure: unknown) => {
        if (request === listRequest.current) {
          setPage(null);
          setError(readableError(failure));
        }
      })
      .finally(() => {
        if (request === listRequest.current) {
          setLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      listRequest.current += 1;
    };
  }, [loadPage, reload]);

  useRefreshOnReturn(() => setReload((value) => value + 1));

  async function loadMore() {
    if (page?.next === null || page === null || loading || moreBusy) return;
    const request = listRequest.current;
    setMoreBusy(true);
    setMoreError("");
    try {
      const answer = await loadPage(page.next);
      if (request === listRequest.current) {
        setPage({ contacts: [...page.contacts, ...answer.contacts], next: answer.next });
      }
    } catch (failure) {
      if (request === listRequest.current) setMoreError(readableError(failure));
    } finally {
      if (request === listRequest.current) setMoreBusy(false);
    }
  }

  const open = useCallback(
    (contact: Contact) => {
      if ("source" in contact) setOpened(contact);
      else onOpen(contact.id);
    },
    [onOpen],
  );
  const renderContact = useCallback(
    ({ item }: { item: Contact }) => <ContactRow contact={item} onOpen={open} palette={palette} />,
    [open, palette],
  );
  const empty = page !== null && page.contacts.length === 0;
  const subtitle =
    page === null || (empty && !query) ? t("contactsContext") : countLine(page, filter, query);
  return (
    <View style={[s.screen, { backgroundColor: palette.paper }]}>
      <View>
        {!hideScene && !keyboardVisible && (
          <SceneHeader
            scene="contacts"
            title={t("contacts")}
            subtitle={subtitle}
            palette={palette}
          />
        )}
      </View>
      <ContactSearch imported={imported} onChange={onQuery} palette={palette} query={typed} />
      <View style={[s.tools, hasLargeText && s.largeTools]}>
        <ListMenu<ContactFilter>
          label={t("contactsShown")}
          value={filter}
          side="start"
          palette={palette}
          options={[
            { value: "chatted", label: t("mobileContactsChatted") },
            { value: "everyone", label: t("contactsEveryone") },
            { value: "imported", label: t("contactsImported") },
          ]}
          onChange={(next) => {
            if (next === filter) return;
            setPage(null);
            setLoading(true);
            setFilter(next);
          }}
        />
        {!imported && (
          <ListMenu<ContactSort>
            label={t("contactsSort")}
            value={sort}
            side="end"
            palette={palette}
            options={[
              { value: "lastSeen", label: t("sortLastSeen") },
              { value: "firstSeen", label: t("sortFirstSeen") },
            ]}
            onChange={setSort}
          />
        )}
      </View>
      <FlatList
        key={filter}
        alwaysBounceVertical
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[s.listContent, { paddingBottom: 16 + dockInset }]}
        data={error ? NO_CONTACTS : (page?.contacts ?? NO_CONTACTS)}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={contactKey}
        ListEmptyComponent={
          loading && page === null ? (
            <ActivityIndicator
              accessibilityLabel={t("loading")}
              color={palette.blue}
              style={s.loader}
            />
          ) : error ? (
            <ScreenError
              error={error}
              onRetry={() => setReload((value) => value + 1)}
              palette={palette}
            />
          ) : (
            <View style={s.centerState}>
              <Text style={[s.stateTitle, { color: palette.ink }]}>
                {t(query ? "contactsNone" : imported ? "importedContactsEmpty" : "contactsEmpty")}
              </Text>
              {!query && !imported && (
                <Text style={[s.stateCopy, { color: palette.sub }]}>{t("contactsEmptyHint")}</Text>
              )}
            </View>
          )
        }
        ListFooterComponent={
          page === null || error || loading ? undefined : (
            <>
              {page.next !== null && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ busy: moreBusy, disabled: moreBusy }}
                  disabled={moreBusy}
                  onPress={() => void loadMore()}
                  style={s.moreButton}
                >
                  {moreBusy ? (
                    <ActivityIndicator color={palette.blue} />
                  ) : (
                    <Text style={[s.moreText, { color: palette.blue }]}>{t("loadMore")}</Text>
                  )}
                </Pressable>
              )}
              {moreError && (
                <View accessibilityRole="alert" style={s.moreError}>
                  <Text style={[s.stateCopy, { color: palette.amber }]}>{moreError}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void loadMore()}
                    style={s.textButton}
                  >
                    <Text style={[s.moreText, { color: palette.blue }]}>{t("mobileRetry")}</Text>
                  </Pressable>
                </View>
              )}
            </>
          )
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              setReload((value) => value + 1);
            }}
            tintColor={palette.blue}
          />
        }
        renderItem={renderContact}
        scrollIndicatorInsets={{ bottom: dockInset }}
        style={s.list}
      />
      <Sheet
        visible={opened !== null}
        onClose={() => setOpened(null)}
        title={t("importedContact")}
        palette={palette}
      >
        {opened && (
          <ImportedDetails
            contact={opened}
            palette={palette}
            pinnedDetails={pinnedDetails}
            url={api.importedContactLink(opened.id)}
          />
        )}
      </Sheet>
    </View>
  );
}

export function ContactsScreen({
  api,
  keyboardVisible,
  palette,
  onDetailChange,
  onOpenConversation,
  onPin,
  onQuery,
  pinnedDetails,
  query,
  readOnly,
}: {
  keyboardVisible: boolean;
  api: ContactsApi;
  palette: Palette;
  /** Tells the app when a contact is open, so the footer hides the search field. */
  onDetailChange(open: boolean): void;
  onOpenConversation(id: string): void;
  /** Null when this operator cannot pin, or the server is from before pins. */
  onPin: PinDetail | null;
  pinnedDetails: string[];
  /** Updates the Contacts list's inline search field. */
  onQuery(value: string): void;
  /** The text in the Contacts list's inline search field. */
  query: string;
  readOnly: boolean;
}) {
  const [contactId, setContactId] = useState<string | null>(null);
  useEffect(() => {
    void api;
    setContactId(null);
  }, [api]);
  const detailChange = useRef(onDetailChange);
  detailChange.current = onDetailChange;
  useEffect(() => {
    detailChange.current(contactId !== null);
    return () => detailChange.current(false);
  }, [contactId]);
  if (contactId !== null) {
    return (
      <ContactView
        api={api}
        contactId={contactId}
        onBack={() => setContactId(null)}
        onOpenConversation={onOpenConversation}
        onPin={onPin}
        palette={palette}
        pinnedDetails={pinnedDetails}
        readOnly={readOnly}
      />
    );
  }
  return (
    <ContactsList
      keyboardVisible={keyboardVisible}
      api={api}
      onQuery={onQuery}
      query={query}
      onOpen={setContactId}
      palette={palette}
      pinnedDetails={pinnedDetails}
    />
  );
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  list: { flex: 1 },
  listContent: { flexGrow: 1, paddingBottom: 16 },
  searchPosition: { marginHorizontal: 16, marginTop: 10 },
  search: {
    minHeight: 36,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingStart: 10,
    paddingEnd: 3,
  },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 8, fontFamily: fonts.body, fontSize: 16 },
  clearSearch: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  tools: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingStart: 16,
    paddingEnd: 8,
    paddingTop: 14,
    paddingBottom: 6,
  },
  largeTools: { flexDirection: "column", alignItems: "flex-start", gap: 2 },
  imported: { paddingHorizontal: 20, paddingBottom: 20, gap: 5 },
  importedDetail: { paddingVertical: 5, gap: 2 },
  loader: { paddingVertical: 72 },
  centerState: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 34,
    paddingVertical: 72,
    gap: 14,
  },
  stateTitle: { fontFamily: fonts.semibold, fontSize: 18, lineHeight: 24, textAlign: "center" },
  stateCopy: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, textAlign: "center" },
  contactRow: {
    minHeight: 72,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  rowDivider: {
    position: "absolute",
    bottom: 0,
    right: 0,
    left: 70,
    height: StyleSheet.hairlineWidth,
  },
  contactCopy: { flex: 1, minWidth: 0, gap: 1 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  contactName: { flex: 1, fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21 },
  contactTime: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  contactEmail: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19 },
  meta: { fontFamily: fonts.body, fontSize: 12.5, lineHeight: 17 },
  moreButton: { minHeight: 54, alignItems: "center", justifyContent: "center" },
  moreText: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20 },
  moreError: { alignItems: "center", paddingHorizontal: 22, paddingBottom: 18, gap: 4 },
  textButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: 15 },
});
