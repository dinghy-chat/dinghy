/** @jsxImportSource react */
// What the team knows about a visitor, in folds: the right panel of a conversation and the contact
// page show the same sections.
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ContactDetail, Conversation, ImportedConversation, Member, PageView } from "./api.ts";
import { MINUTE_MS, shortDate, shortTime } from "./format.ts";
import { HandlerSelect } from "./handler.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { bySource, importedFacts, importedTitle, toolInSentence } from "./imported.tsx";
import { LabelPicker, type LabelPicks } from "./labels.tsx";
import { isLessMotion } from "./motion.ts";
import { countryName, flag, languageName, localTime } from "./place.ts";
import { readStored, store } from "./stored.ts";
import { type TextId, t } from "./text.ts";
import { copy, toast } from "./toast.tsx";
import { Avatar, CopyIcon, DocLink, ErrorNote, failureText, StatusNote } from "./ui.tsx";
import {
  ago,
  avatarLetters,
  bare,
  conversationPreview,
  detailRows,
  linkText,
  pageName,
  presenceLine,
  visitorName,
  webLink,
} from "./visitor.ts";

const PAGES_FIRST = 5;

/** A fold, open or closed as this device last left it. */
function Section({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  children: ReactNode;
}) {
  const key = `dinghy.panel.${id}`;
  const [open, setOpen] = useState(() => readStored(key) !== "closed");
  // One that opens with the panel is still.
  const [isToggled, setToggled] = useState(false);
  return (
    <section className="fold" aria-label={title}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            store(key, open ? "closed" : null);
            setOpen(!open);
            setToggled(true);
          }}
        >
          {title}
          {count !== undefined && <span className="fold-count">{count}</span>}
          <span className="fold-chevron">
            <Icon name="chevron" size={12} />
          </span>
        </button>
      </h3>
      {open && <div className={isToggled ? "fold-body unfolding" : "fold-body"}>{children}</div>}
    </section>
  );
}

export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function LocalTime({ timeZone }: { timeZone: string }) {
  return <>{localTime(timeZone, useNow())}</>;
}

type Place = Pick<Conversation["visitor"], "country" | "timeZone" | "device" | "locale">;

function CopyButton({
  value,
  what,
  children,
}: {
  value: string;
  what: "name" | "email";
  children: ReactNode;
}) {
  const label = t("copyValue", { name: t(what === "name" ? "nameLabel" : "emailLabel") });
  return (
    <button
      type="button"
      className="copy-text-button"
      title={label}
      onClick={() => void copy(value, what === "name" ? "nameCopied" : "emailCopied")}
    >
      {children}
    </button>
  );
}

/**
 * The visitor's name as the panel's title. An email in its place shrinks until it fits on one line,
 * down to 13px. A longer one wraps after its @, at 15px. It is never cut.
 */
function PanelName({ name }: { name: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const at = name.indexOf("@");
  useLayoutEffect(() => {
    const heading = ref.current;
    if (heading === null || at < 0) return;
    const fit = () => {
      heading.style.fontSize = "";
      heading.classList.add("one-line");
      let size = 18;
      while (heading.scrollWidth > heading.clientWidth && size > 13) {
        size -= 0.5;
        heading.style.fontSize = `${size}px`;
      }
      if (heading.scrollWidth <= heading.clientWidth) return;
      heading.classList.remove("one-line");
      heading.style.fontSize = "15px";
    };
    fit();
    let live = true;
    void document.fonts.ready.then(() => live && fit());
    return () => {
      live = false;
    };
  }, [at]);
  if (at < 0) {
    return (
      <h3>
        <CopyButton value={name} what="name">
          {name}
        </CopyButton>
      </h3>
    );
  }
  // Two blocks rather than a <wbr>, which Chrome breaks at even on a line that may not wrap.
  return (
    <h3 ref={ref} className="panel-email">
      <CopyButton value={name} what="email">
        <span className="email-part">{name.slice(0, at + 1)}</span>
        <span className="email-part">{name.slice(at + 1)}</span>
      </CopyButton>
    </h3>
  );
}

export function Tile({
  icon,
  label,
  sub,
  children,
}: {
  icon?: IconName;
  label: string;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="tile">
      {icon !== undefined && <Icon name={icon} size={16} />}
      <dl>
        <dt>{label}</dt>
        <dd>{children}</dd>
        {sub !== undefined && <dd className="tile-sub">{sub}</dd>}
      </dl>
    </div>
  );
}

function PlaceTiles({ visitor }: { visitor: Place }) {
  const { country, timeZone } = visitor;
  const zone = timeZone !== null && localTime(timeZone) !== null ? timeZone : null;
  if (country === null && zone === null && visitor.device === null && visitor.locale === null)
    return null;
  return (
    <div className="place-tiles">
      {(country !== null || zone !== null) && (
        <Tile
          icon="globe"
          label={
            country === null
              ? t("localTimeLabel")
              : zone === null
                ? t("countryLabel")
                : countryName(country)
          }
        >
          {country !== null && <span aria-hidden="true">{flag(country)} </span>}
          {zone === null ? countryName(country ?? "") : <LocalTime timeZone={zone} />}
        </Tile>
      )}
      {visitor.device !== null && (
        <Tile icon="monitor" label={t("deviceLabel")}>
          <span title={visitor.device}>{visitor.device}</span>
        </Tile>
      )}
      {visitor.locale !== null && (
        <Tile icon="textAa" label={t("languageLabel")}>
          {languageName(visitor.locale)}
        </Tile>
      )}
    </div>
  );
}

/** A name such as "id", "orgId" or "account_id", whose value someone may paste elsewhere. */
const ID_NAME = /(^|_)(id|ID)$|[a-z0-9](Id|ID)$/;

interface Details {
  /** The site's ID for a signed-in visitor, with a copy button. */
  userId: string | null;
  attributes: Record<string, unknown> | null;
  pageContext: Record<string, unknown> | null;
}

interface DetailRow {
  name: string;
  value: string;
  link: string | null;
  source: "userId" | "attributes" | "pageContext";
}

/** The names of the details the team pinned, in order, and the change that pins one or unpins it. */
export const PinnedDetails = createContext<{
  names: string[];
  onPin(name: string, pinned: boolean): void;
}>({ names: [], onPin: () => {} });

/** The user ID, then the signed attributes, then what the page sent. */
function rowsOf({ userId, attributes, pageContext }: Details): DetailRow[] {
  const rows: DetailRow[] = [];
  if (userId !== null) {
    rows.push({ name: t("userIdTitle"), value: userId, link: null, source: "userId" });
  }
  for (const [name, value, link] of detailRows(attributes)) {
    rows.push({ name, value, link, source: "attributes" });
  }
  for (const [name, value, link] of detailRows(pageContext)) {
    rows.push({ name, value, link, source: "pageContext" });
  }
  return rows;
}

export const hasDetails = (details: Details) => rowsOf(details).length > 0;

/**
 * One named value, with the whole of it on hover. A signed web address opens in a new tab, and
 * shows the ID it ends with when it has one: anyone can put an address in what a page sends, so
 * unsigned values stay text, in italics. A link or an ID keeps to one line and has a copy button,
 * which copies what the row shows. Other text takes up to 2 lines.
 */
function Detail({
  name,
  value,
  link,
  source,
  isPinned,
  onPin,
}: DetailRow & { isPinned: boolean; onPin(name: string, pinned: boolean): void }) {
  const isSigned = source !== "pageContext";
  const shown = link === null || !isSigned ? value : linkText(link);
  const isCopied = source === "userId" || link !== null || ID_NAME.test(name);
  return (
    <>
      <dt>{name}</dt>
      <dd title={value} className={isSigned ? undefined : "unsigned"}>
        {link === null || !isSigned ? (
          <span className={isCopied ? "detail-value" : "detail-text"}>{value}</span>
        ) : (
          <a className="detail-value" href={link} target="_blank" rel="noopener noreferrer">
            {shown}
          </a>
        )}
        {isCopied && <CopyIcon value={shown} label={t("copyValue", { name })} />}
        {source !== "userId" && (
          <button
            type="button"
            className="pin-button"
            aria-label={t(isPinned ? "detailUnpin" : "detailPin", { name })}
            aria-pressed={isPinned}
            onClick={() => onPin(name, !isPinned)}
          >
            <Icon name={isPinned ? "pinned" : "pin"} size={14} />
          </button>
        )}
      </dd>
    </>
  );
}

const DETAILS_FIRST = 8;
const ALL_DETAILS_KEY = "dinghy.panel.details.all";

/**
 * What the site told about the visitor: the user ID, the details the team pinned, then the others.
 * The first 8 show, or every pinned one when there are more, and the rest on request, as this device
 * last left it. A note says that nobody verified the ones in italics.
 */
export function ContactDetails(details: Details) {
  const [all, setAll] = useState(() => readStored(ALL_DETAILS_KEY) !== null);
  const { names, onPin } = useContext(PinnedDetails);
  const place = ({ name, source }: DetailRow) => {
    if (source === "userId") return -1;
    const at = names.indexOf(name);
    return at === -1 ? names.length : at;
  };
  const rows = rowsOf(details).sort((a, b) => place(a) - place(b));
  const first = Math.max(DETAILS_FIRST, rows.filter((row) => place(row) < names.length).length);
  const shown = all ? rows : rows.slice(0, first);
  return (
    <>
      <dl className="context">
        {shown.map((row) => (
          <Detail
            key={`${row.source} ${row.name}`}
            {...row}
            isPinned={names.includes(row.name)}
            onPin={onPin}
          />
        ))}
      </dl>
      {shown.some((row) => row.source === "pageContext") && (
        <div className="page-context">
          <p className="quiet">
            {t("pageContextItalics")} {t("pageContextNote")}
          </p>
          <DocLink
            path="add-to-your-site#tell-operators-about-the-page"
            text="pageContextDocsLink"
          />
        </div>
      )}
      {rows.length > first && (
        <button
          type="button"
          className="text-button details-more"
          aria-expanded={all}
          onClick={() => {
            store(ALL_DETAILS_KEY, all ? null : "shown");
            setAll(!all);
          }}
        >
          {all ? t("pagesFewer") : t("pagesAll", { count: rows.length })}
        </button>
      )}
    </>
  );
}

/** A pause longer than this between two pages starts a new visit. */
const VISIT_GAP_MS = 30 * MINUTE_MS;

/**
 * The pages the visitor went through, newest first: the title, or the address when the page has
 * none, as a link, and when. A long pause before another day starts an earlier visit under its
 * date, and the newest page is where an online visitor is now. Five at first, and the rest of the 20 on request.
 */
export function PageJourney({ pages, online }: { pages: PageView[]; online: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? pages : pages.slice(0, PAGES_FIRST);
  return (
    <div className="journey">
      <ol>
        {shown.map((page, index) => {
          const link = webLink(page.path);
          const name = pageName(page.title, page.path);
          const newer = shown[index - 1];
          const isNow = online && index === 0;
          // The time beside each page already tells a visit earlier the same day.
          const startsVisit =
            newer !== undefined &&
            Date.parse(newer.viewedAt) - Date.parse(page.viewedAt) > VISIT_GAP_MS &&
            new Date(newer.viewedAt).toDateString() !== new Date(page.viewedAt).toDateString();
          return (
            <Fragment key={`${page.path} ${page.viewedAt}`}>
              {startsVisit && (
                <li className="visit-gap">
                  {t("earlierVisit", { date: shortTime(page.viewedAt) })}
                </li>
              )}
              <li className={isNow ? "now" : undefined}>
                {link === null ? (
                  <span className="page-name">{name}</span>
                ) : (
                  <a
                    className="page-name"
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={bare(link)}
                  >
                    {name}
                  </a>
                )}
                {isNow ? (
                  <span className="here-now">{t("hereNow")}</span>
                ) : (
                  <time dateTime={page.viewedAt} title={new Date(page.viewedAt).toLocaleString()}>
                    {ago(page.viewedAt, Date.now(), "narrow")}
                  </time>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
      {pages.length > PAGES_FIRST && (
        <button type="button" className="text-button" onClick={() => setAll(!all)}>
          {all ? t("pagesFewer") : t("pagesAll", { count: pages.length })}
        </button>
      )}
    </div>
  );
}

function ConversationLinks({
  conversations,
  onOpen,
}: {
  conversations: (ContactDetail["conversations"][number] | ContactDetail["sameEmail"][number])[];
  onOpen(id: string, status: "open" | "closed"): void;
}) {
  return (
    <ul className="conversation-links">
      {conversations.map((one) => (
        <li key={one.id}>
          <button type="button" className="text-button" onClick={() => onOpen(one.id, one.status)}>
            <span className="link-preview">{conversationPreview(one)}</span>
            <small>
              {t(one.status)} · {ago(one.updatedAt, Date.now(), "narrow")}
              {"signedIn" in one && !one.signedIn && ` · ${t("contactNotSignedIn")}`}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function EarlierLinks({
  conversations,
  onOpen,
}: {
  conversations: ImportedConversation[];
  onOpen(id: string): void;
}) {
  return (
    <ul className="conversation-links">
      {conversations.map((one) => (
        <li key={one.id}>
          <button type="button" className="text-button" onClick={() => onOpen(one.id)}>
            <span className="link-preview">{importedTitle(one)}</span>
            <small>
              {shortDate(one.startedAt)} · {importedFacts(one)}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The team's private note. It saves when the field loses focus. */
export function NoteField({
  note,
  onSave,
}: {
  note: string | null;
  onSave(note: string | null): Promise<unknown>;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const draft = edit ?? note ?? "";
  const [failure, setFailure] = useState<TextId | null>(null);
  // A second blur can arrive before the first save. Write in order and leave any new edit alone.
  const saving = useRef<Promise<void> | null>(null);
  const save = () => {
    if (edit === null) return;
    const next = draft.trim() === "" ? null : draft;
    if (saving.current === null && next === note) {
      setEdit(null);
      setFailure(null);
      return;
    }
    const write = async () => {
      setFailure(null);
      try {
        await onSave(next);
        setEdit((current) => (current === draft ? null : current));
        toast("saved");
      } catch (error) {
        setFailure(failureText(error, {}, "actionFailed"));
      }
    };
    const pending = saving.current?.then(write) ?? write();
    saving.current = pending;
    void pending.then(() => {
      if (saving.current === pending) saving.current = null;
    });
  };
  return (
    <>
      <textarea
        className="note-field"
        aria-label={t("panelNote")}
        placeholder={t("notePlaceholder")}
        maxLength={5000}
        value={draft}
        onChange={(event) => setEdit(event.target.value)}
        onBlur={save}
      />
      <ErrorNote text={failure} />
    </>
  );
}

function ContactFolds({
  contact,
  visitor,
  online,
  pages,
  conversationId,
  earlier,
  onOpenConversation,
  onOpenEarlier,
  onNote,
}: {
  /** Null until it loads: the sections from it wait. */
  contact: ContactDetail | null;
  /** The newest facts, from the conversation. */
  visitor: Details;
  online: boolean;
  pages: PageView[];
  /** The conversation on screen, left out of the list. */
  conversationId: string;
  earlier: ImportedConversation[];
  onOpenConversation(id: string, status: "open" | "closed"): void;
  onOpenEarlier(id: string): void;
  onNote(note: string | null): Promise<unknown>;
}) {
  // With the conversations of other visitors with the same email: often the same person, signed
  // out before.
  const others = [...(contact?.conversations ?? []), ...(contact?.sameEmail ?? [])]
    .filter((one) => one.id !== conversationId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <>
      {hasDetails(visitor) && (
        <Section id="details" title={t("panelDetails")}>
          <ContactDetails {...visitor} />
        </Section>
      )}
      {pages.length > 0 && (
        <Section id="journey" title={t("pagesVisited")} count={pages.length}>
          <PageJourney pages={pages} online={online} />
        </Section>
      )}
      {others.length > 0 && (
        <Section id="conversations" title={t("panelOtherConversations")} count={others.length}>
          <ConversationLinks conversations={others} onOpen={onOpenConversation} />
        </Section>
      )}
      {bySource(earlier).map((group) => (
        <Section
          key={group.source}
          id={`earlier-${group.source}`}
          title={t("importedEarlier", { tool: toolInSentence(group.source) })}
          count={group.conversations.length}
        >
          <EarlierLinks conversations={group.conversations} onOpen={onOpenEarlier} />
        </Section>
      ))}
      {contact !== null && (
        <Section id="note" title={t("panelNote")}>
          <NoteField key={contact.id} note={contact.note} onSave={onNote} />
        </Section>
      )}
    </>
  );
}

export function VisitorPanel({
  conversation,
  contact,
  failure,
  online,
  pages,
  members,
  overlay,
  motion,
  onMoved,
  meId,
  onAssign,
  labels,
  onGiveBack,
  onOpenContact,
  onOpenConversation,
  earlier,
  onOpenEarlier,
  onNote,
  onClose,
}: {
  conversation: Conversation;
  contact: ContactDetail | null;
  failure: TextId | null;
  online: boolean | null;
  pages: PageView[];
  members: Member[];
  /** A drawer over the thread, on a narrow screen. */
  overlay: boolean;
  /** Slides in or out after a toggle. Null when it is still. */
  motion: PanelMotion;
  onMoved(): void;
  meId: string;
  onAssign(operatorId: string | null): void;
  labels: LabelPicks;
  onGiveBack(): void;
  onOpenContact(): void;
  onOpenConversation(id: string, status: "open" | "closed"): void;
  /** The visitor's conversations from another tool, or null until they load. */
  earlier: ImportedConversation[] | null;
  onOpenEarlier(id: string): void;
  onNote(note: string | null): Promise<unknown>;
  onClose(): void;
}) {
  const { visitor } = conversation;
  const name = visitorName(visitor);
  const owner = members.find((member) => member.id === conversation.assigneeOperatorId);
  const presence = presenceLine(visitor.lastSeenAt, online);
  return (
    <aside
      className={["visitor-panel", overlay && "overlay", motion].filter(Boolean).join(" ")}
      aria-label={name}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onMoved();
      }}
    >
      <header className="panel-head">
        <div className="panel-who">
          {overlay && (
            <span className="avatar-wrap">
              <Avatar
                name={name}
                letters={avatarLetters(visitor)}
                pictureUrl={visitor.pictureUrl}
              />
              {online === true && <i className="presence-dot" />}
            </span>
          )}
          <div className="panel-name">
            {overlay || name.includes("@") ? (
              <PanelName key={name} name={name} />
            ) : (
              <div className="panel-contact">
                <strong>{t("panelContact")}</strong>
                <CopyIcon value={name} label={t("copyValue", { name: t("nameLabel") })} />
              </div>
            )}
            {visitor.email !== null && visitor.email !== name && (
              <p>
                <CopyButton value={visitor.email} what="email">
                  {visitor.email}
                </CopyButton>
              </p>
            )}
            {overlay && presence !== null && (
              <p className={online === true ? "online" : undefined}>{presence}</p>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={t("viewContact")}
            onClick={onOpenContact}
          >
            <Icon name="contacts" size={18} />
          </button>
          {overlay && (
            <button
              type="button"
              className="icon-button"
              aria-label={t("hidePanel")}
              onClick={onClose}
            >
              <Icon name="close" size={18} />
            </button>
          )}
        </div>
        <PlaceTiles visitor={visitor} />
      </header>
      {conversation.handler && conversation.handler.kind !== "person" && (
        <p className="handler-owner">
          {owner ? t("handlerOwner", { name: owner.name }) : t("unassigned")}
        </p>
      )}
      <div className="panel-bar">
        <HandlerSelect
          conversation={conversation}
          members={members}
          meId={meId}
          onAssign={onAssign}
          onGiveBack={onGiveBack}
        />
        <span
          className={conversation.status === "open" ? "chip open" : "chip"}
          title={t("statusLabel")}
        >
          {t(conversation.status)}
        </span>
        <LabelPicker picks={labels} labelIds={conversation.labelIds} />
      </div>
      <div className="panel-folds">
        <ContactFolds
          contact={contact}
          visitor={{
            userId: visitor.userId,
            attributes: visitor.attributes,
            pageContext: conversation.pageContext,
          }}
          online={online === true}
          pages={pages}
          conversationId={conversation.id}
          earlier={earlier ?? []}
          onOpenConversation={onOpenConversation}
          onOpenEarlier={onOpenEarlier}
          onNote={onNote}
        />
        {failure !== null ? (
          <ErrorNote text={failure} />
        ) : (
          (contact === null || earlier === null) && <StatusNote text="loading" />
        )}
      </div>
    </aside>
  );
}

const PANEL_KEY = "dinghy.panel.open";
const WIDE = "(min-width: 1200px)";

type PanelMotion = "entering" | "leaving" | null;

/**
 * Whether the visitor's panel shows. On a wide screen it remembers this device's choice, and starts
 * open. On a narrower one it opens as a drawer over the thread, and starts closed each time. A
 * toggle slides it in or out, and `shown` keeps it on screen until it has slid out.
 */
export function usePanel() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  const [open, setOpen] = useState(() => wide && readStored(PANEL_KEY) !== "closed");
  useEffect(() => {
    const query = matchMedia(WIDE);
    const changed = () => {
      setWide(query.matches);
      setOpen(query.matches && readStored(PANEL_KEY) !== "closed");
    };
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  const [motion, setMotion] = useState<PanelMotion>(null);
  const toggle = () => {
    if (wide) store(PANEL_KEY, open ? "closed" : null);
    setMotion(isLessMotion() ? null : open ? "leaving" : "entering");
    setOpen(!open);
  };
  const moved = () => setMotion(null);
  return { open, shown: open || motion === "leaving", motion, wide, toggle, moved };
}
