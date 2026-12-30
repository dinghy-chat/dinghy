/** @jsxImportSource react */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_HELP_DESIGN,
  HELP_FOOTER_LINKS_MAX,
  HELP_HEADER_LINKS_MAX,
  HELP_HEADLINE_MAX,
  HELP_LABEL_MAX,
  HELP_LINK_MAX,
  HELP_POPULAR_MAX,
  HELP_SUGGESTIONS_MAX,
  type HelpDesign,
  type HelpHeader,
  type HelpLink,
  type HelpTemplate,
  type HelpTexts,
  NO_HELP_TEXTS,
} from "../../../packages/widget/src/help-design.ts";
import {
  HELP_ICON_NAMES,
  HELP_ICONS,
  type HelpIcon,
} from "../../../packages/widget/src/help-icons.ts";
import { DEFAULT_COLORS } from "../../../packages/widget/src/shared.ts";
import type {
  HelpCategory,
  HelpCenterOverview,
  HelpPreviewPage,
  ListedArticle,
  WorkspaceApi,
} from "./api.ts";
import { ColorField, FormSection, LeaveGuard, SettingsSave } from "./appearance.tsx";
import {
  designChange,
  isWhole,
  shownChange,
  wholeAddress,
  withTemplate,
} from "./help-design-change.ts";
import { localeLabel } from "./help-parts.tsx";
import { Icon } from "./icons.tsx";
import { useAction, useLoad } from "./load.ts";
import { Menu, Popover, Select } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  Choices,
  ErrorNote,
  failureText,
  ImageUpload,
  Loading,
  type Option,
  type OptionCard,
  OptionCards,
  SettingRow,
  type UploadText,
} from "./ui.tsx";
import { PreviewFrame } from "./widget-drawing.tsx";

/** Rounded boxes at `x, y, width, height`, in one of the drawing's 3 tones. */
const boxes = (tone: "main" | "paper" | "line", places: [number, number, number, number][]) =>
  places.map(([x, y, width, height]) => (
    <rect
      key={`${x}/${y}`}
      className={tone}
      {...{ x, y, width, height }}
      rx={Math.min(3, height / 2)}
    />
  ));
const drawing = (...parts: ReactNode[][]) => (
  <svg className="help-art" viewBox="0 0 120 84" aria-hidden="true">
    {parts.flat()}
  </svg>
);
const TEMPLATES: OptionCard<HelpTemplate>[] = [
  {
    value: "spotlight",
    label: "helpSpotlight",
    hint: "helpSpotlightHint",
    art: drawing(
      boxes("main", [[-4, -4, 128, 43]]),
      boxes("paper", [
        [34, 16, 52, 8],
        [10, 32, 30, 20],
        [45, 32, 30, 20],
        [80, 32, 30, 20],
        [10, 57, 30, 20],
        [45, 57, 30, 20],
        [80, 57, 30, 20],
      ]),
    ),
  },
  {
    value: "guide",
    label: "helpGuide",
    hint: "helpGuideHint",
    art: drawing(
      boxes("line", [
        [-4, 11, 128, 1],
        [30, 12, 1, 80],
        [7, 20, 16, 3],
        [7, 28, 12, 3],
        [7, 36, 16, 3],
        [7, 44, 10, 3],
        [40, 38, 30, 3],
        [40, 45, 24, 3],
        [78, 38, 32, 3],
        [78, 45, 26, 3],
        [40, 60, 30, 3],
        [40, 67, 20, 3],
        [78, 60, 32, 3],
        [78, 67, 26, 3],
      ]),
      boxes("main", [[40, 20, 42, 8]]),
    ),
  },
  {
    value: "cover",
    label: "helpCover",
    hint: "helpCoverHint",
    art: drawing(
      boxes("main", [[-4, -4, 128, 46]]),
      [
        <circle key="sun" className="glow" cx="94" cy="13" r="7" />,
        <path key="hills" className="glow" d="M40 42 66 18l15 14 12-10 27 20Z" />,
      ],
      boxes("paper", [[10, 26, 48, 8]]),
      boxes("line", [
        [10, 50, 30, 16],
        [45, 50, 30, 16],
        [80, 50, 30, 16],
        [10, 71, 22, 3],
        [45, 71, 22, 3],
        [80, 71, 22, 3],
      ]),
    ),
  },
];
const THEMES: Option<HelpDesign["theme"]>[] = [
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
  { value: "auto", label: "helpThemeAuto" },
];
const HEADERS: Option<HelpHeader>[] = [
  { value: "color", label: "helpHeaderColor" },
  { value: "plain", label: "helpHeaderPlain" },
  { value: "image", label: "helpHeaderPhoto" },
];
const FONTS: Option<HelpDesign["font"]>[] = [
  { value: "system", label: "helpFontSystem" },
  { value: "sans", label: "helpFontSans" },
  { value: "serif", label: "helpFontSerif" },
  { value: "rounded", label: "helpFontRounded" },
];
const CORNERS: Option<HelpDesign["corners"]>[] = [
  { value: "square", label: "helpCornersSquare" },
  { value: "soft", label: "helpCornersSoft" },
  { value: "round", label: "helpCornersRound" },
];
const PHOTO_TEXT: UploadText = {
  upload: "helpPhotoUpload",
  replace: "helpPhotoReplace",
  remove: "helpPhotoRemove",
  preview: "helpPhotoPreview",
  tooLarge: "helpImageTooLarge",
  rule: "helpPhotoRule",
};

/** The articles that the search for a popular one lists at once. */
const FOUND_MAX = 30;
/** How long the form rests before the preview loads again. */
const PREVIEW_WAIT_MS = 250;
/** The width that each preview is drawn at, before it is scaled to fit. */
const COMPUTER_PX = 1280;
const PHONE_PX = 390;

/** A page of the help center, scaled to the width there is. A new one replaces it once it loaded. */
function PreviewPage({
  api,
  page,
  locale,
  change,
  saves,
  width,
}: {
  api: WorkspaceApi;
  page: HelpPreviewPage;
  locale: string;
  /** What nobody saved yet, as JSON. */
  change: string;
  /** How many saves the form made. A new one loads the page again, whose change can be the same. */
  saves: number;
  width: number;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const fit = () => setScale(Math.min(1, element.clientWidth / width));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    let isLatest = true;
    const timer = setTimeout(async () => {
      const path = await api.helpPreviewPath(page, locale, change);
      if (isLatest) setAsked(`${path}#${saves}`);
    }, PREVIEW_WAIT_MS);
    return () => {
      isLatest = false;
      clearTimeout(timer);
    };
  }, [api, page, locale, change, saves]);
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ path: string; text: TextId } | null>(null);
  const failure = failed !== null && failed.path === asked ? failed.text : null;

  const swap = async (frame: HTMLIFrameElement, path: string) => {
    // The server's page is inert. Anything else is an error, which the same request explains.
    if (frame.contentDocument?.body.inert !== true) {
      const reason = await api.helpPreviewFailure(path);
      setFailed({ path, text: failureText(reason, {}) });
      return;
    }
    const before = stage.current?.querySelector<HTMLIFrameElement>("iframe[data-shown='true']");
    frame.contentWindow?.scrollTo(0, before?.contentWindow?.scrollY ?? 0);
    setShown(path);
  };
  const frames = [...new Set([shown, asked])].filter((one) => one !== null);
  return (
    <>
      <div className="help-stage" ref={stage} style={{ maxWidth: width }}>
        {shown === null && <Loading failure={failure} />}
        {frames.map((one) => (
          <iframe
            key={one}
            src={one}
            title={t("previewTitle")}
            data-shown={one === shown}
            tabIndex={one === shown ? 0 : -1}
            style={{ width, height: `${100 / scale}%`, transform: `scale(${scale})` }}
            onLoad={(event) => {
              if (one !== shown) void swap(event.currentTarget, one);
            }}
          />
        ))}
      </div>
      {shown !== null && <ErrorNote text={failure} />}
    </>
  );
}

type View = HelpPreviewPage | "phone";
const VIEWS: Option<View>[] = [
  { value: "home", label: "helpPreviewHome" },
  { value: "article", label: "helpPreviewArticle" },
  { value: "phone", label: "helpPreviewPhone" },
];

function DesignPreview({
  api,
  locale,
  main,
  change,
  saves,
}: {
  api: WorkspaceApi;
  locale: string;
  main: string;
  change: Partial<HelpDesign>;
  saves: number;
}) {
  const [view, setView] = useState<View>("home");
  return (
    <PreviewFrame
      controls={
        <div className="help-views">
          <Choices<View>
            label={t("previewTitle")}
            variant="outlined"
            value={view}
            options={VIEWS}
            onChange={setView}
          />
        </div>
      }
    >
      <PreviewPage
        // Another page starts empty, so it never shows the one before it.
        key={`${view}/${locale}`}
        api={api}
        page={view === "phone" ? "home" : view}
        locale={locale}
        change={JSON.stringify(shownChange(change, locale, main))}
        saves={saves}
        width={view === "phone" ? PHONE_PX : COMPUTER_PX}
      />
    </PreviewFrame>
  );
}

/** A list with one more place, up to `max`, and what each row does with its place. */
function Rows<T>({
  values,
  max,
  add,
  empty,
  row,
  onChange,
}: {
  values: T[];
  max: number;
  add: TextId;
  empty: T;
  row(value: T, set: (value: T) => void, tools: ReactNode, index: number): ReactNode;
  onChange(values: T[]): void;
}) {
  const move = (from: number, to: number) => {
    const next = [...values];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  return (
    <div className="help-rows">
      {values.map((value, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no ID, and keep no state.
        <div key={index} className="help-row">
          {row(
            value,
            (next) => onChange(values.map((one, at) => (at === index ? next : one))),
            <Menu
              label={t("helpRowMenu", { number: index + 1 })}
              buttonClass="icon-button"
              placement="floating"
              items={[
                ...(index > 0
                  ? [
                      {
                        label: t("moveUp"),
                        lead: <Icon name="arrowUp" size={16} />,
                        onSelect: () => move(index, index - 1),
                      },
                    ]
                  : []),
                ...(index < values.length - 1
                  ? [
                      {
                        label: t("moveDown"),
                        lead: <Icon name="arrowDown" size={16} />,
                        onSelect: () => move(index, index + 1),
                      },
                    ]
                  : []),
                {
                  label: t("removeYes"),
                  lead: <Icon name="trash" size={16} />,
                  danger: true,
                  onSelect: () => onChange(values.filter((_, at) => at !== index)),
                },
              ]}
            >
              <Icon name="dots" size={18} />
            </Menu>,
            index,
          )}
        </div>
      ))}
      {values.length < max && (
        <button type="button" className="pill small" onClick={() => onChange([...values, empty])}>
          <Icon name="plus" size={16} />
          {t(add)}
        </button>
      )}
    </div>
  );
}

function LinkRows({
  label,
  hint,
  links,
  max,
  onChange,
}: {
  label: TextId;
  hint?: string | undefined;
  links: HelpLink[];
  max: number;
  onChange(links: HelpLink[]): void;
}) {
  return (
    <SettingRow label={t(label)} hint={hint} stacked>
      {() => (
        <Rows
          values={links}
          max={max}
          add={max === 1 ? "helpButtonAdd" : "helpLinkAdd"}
          empty={{ label: "", url: "" }}
          onChange={onChange}
          row={(link, set, tools, index) => {
            const place = { list: t(label), number: index + 1 };
            return (
              <>
                <input
                  aria-label={t("helpLinkLabel", place)}
                  placeholder={t("helpLinkLabelShort")}
                  maxLength={HELP_LABEL_MAX}
                  required={link.url.trim() !== ""}
                  autoComplete="off"
                  value={link.label}
                  onChange={(event) => set({ ...link, label: event.target.value })}
                />
                <input
                  type="url"
                  aria-label={t("helpLinkUrl", place)}
                  placeholder="https://acme.com"
                  maxLength={HELP_LINK_MAX}
                  pattern="(https?|mailto):.+"
                  title={t("helpLinkRule")}
                  required={link.label.trim() !== ""}
                  autoComplete="off"
                  spellCheck={false}
                  value={link.url}
                  onChange={(event) => set({ ...link, url: event.target.value })}
                  onBlur={() => set({ ...link, url: wholeAddress(link.url) })}
                />
                {tools}
              </>
            );
          }}
        />
      )}
    </SettingRow>
  );
}

function WordsFields({
  texts,
  hasSuggestions,
  linksFrom,
  onChange,
}: {
  texts: HelpTexts;
  /** Whether the template shows searches to try. */
  hasSuggestions: boolean;
  /** The language whose links this one uses until it has its own, or null for the main one. */
  linksFrom: string | null;
  onChange(texts: HelpTexts): void;
}) {
  const hint =
    linksFrom === null ? undefined : t("helpLinksFrom", { language: localeLabel(linksFrom) });
  return (
    <div className="setting-rows">
      <SettingRow label={t("helpHeadline")} hint={t("helpHeadlineHint")} stacked>
        {(hintId) => (
          <input
            aria-label={t("helpHeadline")}
            aria-describedby={hintId}
            maxLength={HELP_HEADLINE_MAX}
            autoComplete="off"
            value={texts.headline}
            onChange={(event) => onChange({ ...texts, headline: event.target.value })}
          />
        )}
      </SettingRow>
      {hasSuggestions && (
        <SettingRow label={t("helpSuggestions")} hint={t("helpSuggestionsHint")} stacked>
          {() => (
            <Rows
              values={texts.suggestions}
              max={HELP_SUGGESTIONS_MAX}
              add="helpSuggestionAdd"
              empty=""
              onChange={(suggestions) => onChange({ ...texts, suggestions })}
              row={(value, set, tools, index) => (
                <>
                  <input
                    aria-label={t("helpSuggestionLabel", { number: index + 1 })}
                    maxLength={HELP_LABEL_MAX}
                    autoComplete="off"
                    value={value}
                    onChange={(event) => set(event.target.value)}
                  />
                  {tools}
                </>
              )}
            />
          )}
        </SettingRow>
      )}
      <LinkRows
        label="helpHeaderLinks"
        hint={hint}
        links={texts.headerLinks}
        max={HELP_HEADER_LINKS_MAX}
        onChange={(headerLinks) => onChange({ ...texts, headerLinks })}
      />
      <LinkRows
        label="helpHeaderButton"
        hint={hint}
        links={texts.button === null ? [] : [texts.button]}
        max={1}
        onChange={([button = null]) => onChange({ ...texts, button })}
      />
      <LinkRows
        label="helpFooterLinks"
        hint={hint}
        links={texts.footerLinks}
        max={HELP_FOOTER_LINKS_MAX}
        onChange={(footerLinks) => onChange({ ...texts, footerLinks })}
      />
    </div>
  );
}

function CategoryIcon({ icon }: { icon: HelpIcon }) {
  const [light, outline] = HELP_ICONS[icon];
  return (
    <svg width="22" height="22" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <path d={light} opacity=".2" />
      <path d={outline} />
    </svg>
  );
}

function IconFields({
  categories,
  icons,
  onChange,
}: {
  categories: HelpCategory[];
  icons: HelpDesign["icons"];
  onChange(icons: HelpDesign["icons"]): void;
}) {
  return (
    <SettingRow label={t("helpIcons")} hint={t("helpIconsHint")} stacked>
      {() => (
        <ul className="help-icon-list">
          {categories.map(({ groupId, name }) => {
            const chosen = icons[groupId];
            // Without the icon of a category that is gone.
            const set = (icon: HelpIcon | null) =>
              onChange(
                Object.fromEntries(
                  categories.flatMap((one) => {
                    const its = one.groupId === groupId ? icon : icons[one.groupId];
                    return its ? [[one.groupId, its]] : [];
                  }),
                ),
              );
            return (
              <li key={groupId}>
                <Popover
                  label={t("helpIconFor", { name })}
                  side="start"
                  buttonClass="help-icon-button"
                  buttonContent={
                    chosen === undefined ? (
                      <Icon name="plus" size={16} />
                    ) : (
                      <CategoryIcon icon={chosen} />
                    )
                  }
                >
                  {(finish) => (
                    <>
                      <div className="help-icon-grid">
                        {HELP_ICON_NAMES.map((icon) => (
                          <button
                            key={icon}
                            type="button"
                            aria-label={icon.replaceAll("-", " ")}
                            title={icon.replaceAll("-", " ")}
                            aria-pressed={icon === chosen}
                            onClick={() => {
                              set(icon);
                              finish();
                            }}
                          >
                            <CategoryIcon icon={icon} />
                          </button>
                        ))}
                      </div>
                      {chosen !== undefined && (
                        <button
                          type="button"
                          className="pill small"
                          onClick={() => {
                            set(null);
                            finish();
                          }}
                        >
                          {t("helpIconRemove")}
                        </button>
                      )}
                    </>
                  )}
                </Popover>
                <span className="chosen-name">{name}</span>
              </li>
            );
          })}
        </ul>
      )}
    </SettingRow>
  );
}

function ArticleSearch({
  articles,
  onPick,
}: {
  articles: ListedArticle[];
  onPick(groupId: string): void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const found = articles.filter((one) => one.title.toLowerCase().includes(term));
  return (
    <>
      <input
        type="text"
        aria-label={t("articlesSearch")}
        placeholder={t("articlesSearch")}
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          // Enter would save the form.
          event.preventDefault();
          if (term !== "" && found[0] !== undefined) onPick(found[0].groupId);
        }}
      />
      {found.length === 0 ? (
        <p className="hint">{t("articlesNoMatch")}</p>
      ) : (
        <ul className="help-found">
          {found.slice(0, FOUND_MAX).map((one) => (
            <li key={one.groupId}>
              <button type="button" onClick={() => onPick(one.groupId)}>
                {one.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The popular articles in order. One that is a draft again does not show, and the next change drops it. */
function PopularFields({
  articles,
  popular,
  onChange,
}: {
  /** One for each article that readers can open, whatever its languages. */
  articles: ListedArticle[];
  popular: string[];
  onChange(popular: string[]): void;
}) {
  const byGroup = new Map(articles.map((one) => [one.groupId, one]));
  const picked = popular.flatMap((id) => byGroup.get(id) ?? []);
  const ids = picked.map((one) => one.groupId);
  const move = (from: number, to: number) => {
    const next = [...ids];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  return (
    <SettingRow
      label={t("helpPopular")}
      hint={t("helpPopularHint", { count: HELP_POPULAR_MAX })}
      stacked
    >
      {() => (
        <div className="help-rows">
          {picked.length > 0 && (
            <ol className="chosen-members">
              {picked.map(({ groupId, title }, index) => (
                <li key={groupId}>
                  <span className="chosen-name">{title}</span>
                  <button
                    type="button"
                    className="round"
                    aria-label={t("widgetChosenUp", { name: title })}
                    disabled={index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <Icon name="arrowUp" size={16} />
                  </button>
                  <button
                    type="button"
                    className="round down"
                    aria-label={t("widgetChosenDown", { name: title })}
                    disabled={index === picked.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <Icon name="arrowUp" size={16} />
                  </button>
                  <button
                    type="button"
                    className="round"
                    aria-label={t("widgetChosenRemove", { name: title })}
                    onClick={() => onChange(ids.filter((id) => id !== groupId))}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </li>
              ))}
            </ol>
          )}
          {articles.length === 0 && <p className="hint">{t("helpPopularNone")}</p>}
          {articles.length > ids.length && ids.length < HELP_POPULAR_MAX && (
            <Popover
              label={t("helpPopularAdd")}
              side="start"
              buttonClass="pill small"
              buttonContent={
                <>
                  <Icon name="plus" size={16} />
                  {t("helpPopularAdd")}
                </>
              }
            >
              {(finish) => (
                <ArticleSearch
                  articles={articles.filter((one) => !ids.includes(one.groupId))}
                  onPick={(id) => {
                    onChange([...ids, id]);
                    finish();
                  }}
                />
              )}
            </Popover>
          )}
        </div>
      )}
    </SettingRow>
  );
}

/** One row for each group of translations: the one in the main language, or else the first. */
function oneEach<T extends { groupId: string; locale: string }>(rows: T[], main: string): T[] {
  const byGroup = new Map<string, T>();
  for (const row of rows) {
    if (row.locale === main || !byGroup.has(row.groupId)) byGroup.set(row.groupId, row);
  }
  return [...byGroup.values()];
}

/**
 * Help center > Design: the template and what a team changes in it, beside the real pages with the
 * changes that nobody saved yet.
 */
export function HelpDesignTab({
  api,
  overview,
  articles,
  locales,
  onSaved,
}: {
  api: WorkspaceApi;
  overview: HelpCenterOverview;
  articles: ListedArticle[];
  locales: string[];
  onSaved(overview: HelpCenterOverview): void;
}) {
  const { center, suggested } = overview;
  const saved = center?.design ?? DEFAULT_HELP_DESIGN;
  const main = center?.defaultLocale ?? suggested.defaultLocale;
  const widget = useLoad(() => api.widget(), [api]);
  // Null until the first change, so the form shows what is saved until then.
  const [edited, setEdited] = useState<HelpDesign | null>(null);
  const [uploaded, setUploaded] = useState<{ id: string; url: string } | null>(null);
  // A save or a discard waits for the photo, which would otherwise come after it.
  const [isUploading, setIsUploading] = useState(false);
  const [saves, setSaves] = useState(0);
  // Also one whose articles are gone, so the team can empty its words.
  const languages = [
    ...new Set([
      ...(locales.includes(main) ? [] : [main]),
      ...locales,
      ...Object.keys(saved.texts),
    ]),
  ];
  const [chosenLocale, setLocale] = useState(main);
  // A language leaves the list once a save emptied its words.
  const locale = languages.includes(chosenLocale) ? chosenLocale : main;
  const { busy, failure, setFailure, run } = useAction(() => toast("saved"), {
    400: "helpDesignInvalid",
  });

  const design = edited ?? saved;
  const changes = designChange(saved, design);
  const unsaved = Object.keys(changes).length > 0;
  const change = (next: Partial<HelpDesign>) => {
    // From the latest, because a photo arrives while the team edits on.
    setEdited((latest) => ({ ...(latest ?? saved), ...next }));
    setFailure(null);
  };
  const save = () =>
    run(async () => {
      onSaved(await api.changeHelpCenter({ design: changes }));
      setEdited(null);
      setSaves((count) => count + 1);
    });
  const photoUrl =
    design.headerImageId === null
      ? null
      : uploaded?.id === design.headerImageId
        ? uploaded.url
        : (center?.headerImageUrl ?? null);
  const headers =
    design.template === "guide" ? HEADERS.filter((one) => one.value !== "image") : HEADERS;

  return (
    <div className="help-design">
      <LeaveGuard unsaved={unsaved || isUploading} save={save} busy={busy || isUploading} />
      <DesignPreview
        api={api}
        locale={locale}
        main={main}
        change={designChange(saved, design, isWhole)}
        saves={saves}
      />
      <form
        className="widget-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (unsaved && !busy && !isUploading) void save();
        }}
      >
        <fieldset className="widget-sections" disabled={busy}>
          <FormSection title="helpTemplate">
            <OptionCards
              label={t("helpTemplate")}
              value={design.template}
              options={TEMPLATES}
              onChange={(template) => change(withTemplate(design, template))}
            />
          </FormSection>
          <FormSection title="widgetLayoutTitle">
            <div className="setting-rows">
              <SettingRow label={t("widgetColorPrimary")} hint={t("helpColorHint")}>
                {(hintId) => (
                  <ColorField
                    describedBy={hintId}
                    label={t("widgetColorPrimary")}
                    value={design.color}
                    fallback={widget.data?.primary ?? DEFAULT_COLORS.primary}
                    onChange={(color) => change({ color })}
                  />
                )}
              </SettingRow>
              <SettingRow
                label={t("widgetTheme")}
                hint={design.theme === "auto" ? t("helpThemeAutoHint") : undefined}
                stacked
              >
                {(hintId) => (
                  <Choices
                    describedBy={hintId}
                    label={t("widgetTheme")}
                    variant="outlined"
                    full
                    value={design.theme}
                    options={THEMES}
                    onChange={(theme) => change({ theme })}
                  />
                )}
              </SettingRow>
              <SettingRow label={t("helpHeader")} stacked>
                {() => (
                  <Choices
                    label={t("helpHeader")}
                    variant="outlined"
                    full
                    value={design.header}
                    options={headers}
                    onChange={(header) => change({ header })}
                  />
                )}
              </SettingRow>
              {/* It stays while a photo uploads, so a second one cannot start. */}
              {(design.header === "image" || isUploading) && (
                <SettingRow label={t("helpPhoto")} hint={t("helpPhotoHint")} stacked>
                  {() => (
                    <ImageUpload
                      url={photoUrl}
                      text={PHOTO_TEXT}
                      onUpload={async (file) => {
                        setIsUploading(true);
                        try {
                          const { markdown, url } = await api.addHelpImage(file);
                          const id = markdown.replace("image:", "");
                          setUploaded({ id, url });
                          change({ headerImageId: id });
                        } finally {
                          setIsUploading(false);
                        }
                      }}
                      onRemove={async () => change({ headerImageId: null })}
                    />
                  )}
                </SettingRow>
              )}
              <SettingRow label={t("helpFont")} stacked>
                {() => (
                  <Choices
                    label={t("helpFont")}
                    variant="outlined"
                    full
                    value={design.font}
                    options={FONTS}
                    onChange={(font) => change({ font })}
                  />
                )}
              </SettingRow>
              <SettingRow label={t("helpCorners")} stacked>
                {() => (
                  <Choices
                    label={t("helpCorners")}
                    variant="outlined"
                    full
                    value={design.corners}
                    options={CORNERS}
                    onChange={(corners) => change({ corners })}
                  />
                )}
              </SettingRow>
            </div>
          </FormSection>
          <FormSection title="helpWords">
            {languages.length > 1 && (
              <Select
                label={t("helpLanguage")}
                value={locale}
                choices={languages.map((value) => ({ value, label: localeLabel(value) }))}
                onChange={setLocale}
              />
            )}
            <WordsFields
              texts={design.texts[locale] ?? NO_HELP_TEXTS}
              hasSuggestions={design.template !== "guide"}
              linksFrom={locale === main ? null : main}
              onChange={(texts) => change({ texts: { ...design.texts, [locale]: texts } })}
            />
          </FormSection>
          <FormSection title="helpHome">
            <div className="setting-rows">
              {overview.categories.length > 0 && design.template !== "cover" && (
                <IconFields
                  categories={oneEach(
                    overview.categories.filter((one) => one.parentId === null),
                    main,
                  )}
                  icons={design.icons}
                  onChange={(icons) => change({ icons })}
                />
              )}
              <PopularFields
                articles={oneEach(
                  articles.filter((one) => one.publishedAt !== null),
                  main,
                )}
                popular={design.popular}
                onChange={(popular) => change({ popular })}
              />
            </div>
          </FormSection>
        </fieldset>
        <SettingsSave
          unsaved={unsaved}
          busy={busy || isUploading}
          error={failure}
          discard={() => {
            setEdited(null);
            setFailure(null);
          }}
        />
      </form>
    </div>
  );
}
