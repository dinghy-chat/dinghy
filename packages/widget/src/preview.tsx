/** @jsxImportSource preact */
// The operator app's preview of the Widget tab: the chat's own pieces, with sample messages, and no
// request to any server. It changes with each edit, before a save.
import { render } from "preact";
import { useRef } from "preact/hooks";
import { knownHours, nextOpening } from "./hours.ts";
import { LAUNCHER_CSS, LAUNCHER_ICONS, type LauncherKind, paintColors } from "./launcher.ts";
import { EmailSlot } from "./motion.tsx";
import { Choices } from "./outbound.tsx";
import {
  Branding,
  backLine,
  ChatHead,
  ChatLine,
  Composer,
  CSS,
  EmailCard,
  EmptyLog,
  emailLayout,
  type Line,
  sayer,
  startsRun,
} from "./panel.tsx";
import type { OutboundButton, OutboundShow, SavedAppearance, TeamFace } from "./shared.ts";

// The open panel, and under it the launcher on its side, as in the corner of a site. The panel
// stays in its box, where on a phone it would fill the screen. `.stage .panel` is as specific as
// the phone's rule, and this sheet comes after. The icon's wrapper is no box of its own.
const PREVIEW_CSS = `
:host{display:block}
.stage .preview{position:static}
.stage{display:flex;flex-direction:column;align-items:flex-end;gap:16px}
:host([data-side=left]) .stage{align-items:flex-start}
.stage .panel{position:relative;inset:auto;width:100%;max-width:400px;height:620px;max-height:none;border-radius:var(--dinghy-radius,var(--d-radius,16px))}
.stage .launcher{flex:none}
.launcher i{display:contents}
@container widget-picker (height > 0px) {
  .stage{height:100%}
}
/* On short screens, show the email request before the sample reply arrives. */
@container widget-picker (height < 570px) {
  .log:has(.card){zoom:0.88;padding-block:12px}
}
@container widget-picker (height < 510px) {
  .log:has(.card) .entry+.entry{display:none}
}
`;

/** The sample conversation, in the operator app's words. */
interface PreviewSample {
  question: string;
  answer: string;
  /** Who answers: a member who replied lately, or the operator who looks. */
  author: TeamFace;
}

/** A message from the team, which shows as it asks in place of the sample conversation. */
interface PreviewOutbound {
  body: string;
  buttons: OutboundButton[];
  show: OutboundShow;
  author: TeamFace;
}

export interface PreviewProps {
  appearance: SavedAppearance;
  /** The colors the panel shows: the saved theme, or for auto, the visitor's device. */
  theme: "light" | "dark";
  sample: PreviewSample;
  outbound?: PreviewOutbound;
  availability?: "online" | "away" | "closed";
  /** The server sends email, so the chat asks for an address. */
  emailAvailable?: boolean;
  /** The team's unread replies go by email. */
  emailReplies?: boolean;
}

const ignore = () => {};
const preventSubmit = (event: Event) => event.preventDefault();

function sampleLines({ question, answer, author }: PreviewSample): Line[] {
  const line = { seq: null, attachment: null, status: "sent" } as const;
  return [
    { ...line, id: "question", body: question, fromVisitor: true, author: null },
    { ...line, id: "answer", body: answer, fromVisitor: false, author: { ...author, bot: false } },
  ];
}

/** A usual reply time of 2 minutes, a sample as the messages are: the real one needs a server. */
const SAMPLE_REPLY_SECONDS = 120;

/** Two members online, as a sample, so the owner sees the dots. */
const sampleOnline = ({ faces, team }: SavedAppearance) =>
  (faces.length > 0 ? faces : team).slice(0, 2).map((face) => face.id);

/** The launcher as the loader draws it. The label carries the chat's title. */
function Launcher({ kind, title, nudge }: { kind: LauncherKind; title: string; nudge: boolean }) {
  return (
    <span class={nudge ? `launcher ${kind} nudge` : `launcher ${kind}`}>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed string from launcher.ts. */}
      <i dangerouslySetInnerHTML={{ __html: LAUNCHER_ICONS[kind] }} />
      {kind === "label" && <b>{title}</b>}
    </span>
  );
}

/** The team's message as a line of the chat, with its buttons. */
function OutboundLine({ outbound }: { outbound: PreviewOutbound }) {
  const line: Line = {
    id: "outbound",
    seq: null,
    attachment: null,
    status: "sent",
    body: outbound.body,
    fromVisitor: false,
    author: { ...outbound.author, bot: false },
  };
  return (
    <>
      <ChatLine line={line} showAuthor onView={ignore} onUploadError={ignore} onRetry={ignore} />
      <Choices one={{ id: line.id, buttons: outbound.buttons }} onPress={ignore} />
    </>
  );
}

function Preview(props: PreviewProps) {
  const { appearance, outbound } = props;
  // A badge or a card waits by the closed chat, so the launcher shows alone, with its dot.
  if (outbound !== undefined && outbound.show !== "chat") {
    const say = sayer(appearance, props.emailReplies === true);
    const { launcher } = appearance;
    return (
      <div class="stage">
        {outbound.show === "preview" && (
          <aside class="preview">
            <OutboundLine outbound={outbound} />
          </aside>
        )}
        {launcher !== "hidden" && <Launcher kind={launcher} title={say("title")} nudge />}
      </div>
    );
  }
  return <OpenPreview {...props} />;
}

function OpenPreview({
  appearance,
  sample,
  outbound,
  availability = "online",
  emailAvailable = false,
  emailReplies = false,
}: PreviewProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const say = sayer(appearance, emailReplies);
  const online = availability === "online";
  const hours = availability === "closed" ? knownHours(appearance.hours) : null;
  const back = hours && nextOpening(hours, Date.now());
  const { launcher, mascot } = appearance;
  const emailAsk = availability === "closed" ? "before_first" : appearance.emailAsk;
  // The sample visitor has written, unless the email comes first.
  const email = emailLayout(emailAsk, {
    mayAsk: emailAvailable,
    chatted: emailAsk !== "before_first",
    known: true,
  });
  const lines =
    email.composer && outbound === undefined ? sampleLines(sample).slice(0, online ? 2 : 1) : [];
  const card = (
    <EmailCard
      face={appearance.team[0] ?? null}
      emailReplies={emailReplies}
      afterFirst={email.composer}
      email=""
      bad={null}
      onInput={ignore}
      onSubmit={preventSubmit}
    />
  );
  return (
    <div class="stage">
      <section class="panel">
        <ChatHead
          scene={online ? "waiting" : "away"}
          online={online}
          back={back ? backLine(back, new Date()) : undefined}
          members={online ? sampleOnline(appearance) : []}
          replySeconds={SAMPLE_REPLY_SECONDS}
          saved={appearance}
          say={say}
          onHelp={appearance.hasArticles ? ignore : undefined}
          onClose={ignore}
        />
        <div class="log">
          <div class="history">
            {outbound !== undefined && <OutboundLine outbound={outbound} />}
            {lines.length === 0 && outbound === undefined && (
              <EmptyLog
                base={new URL("/widget/", location.href).href}
                mascot={mascot}
                greeting={say("empty")}
                onHelp={appearance.hasArticles ? ignore : undefined}
              />
            )}
            {lines.map((line, index) => (
              <div class="entry turn" key={line.id}>
                <ChatLine
                  line={line}
                  showAuthor={startsRun(line, lines[index - 1])}
                  onView={ignore}
                  onUploadError={ignore}
                  onRetry={ignore}
                />
                {/* The card follows the sample visitor's message, as in the chat. */}
                {line.fromVisitor && email.form && <EmailSlot view="ask">{card}</EmailSlot>}
              </div>
            ))}
          </div>
        </div>
        <EmailSlot dock view={email.composer ? "compose" : "ask"}>
          {email.form && !email.composer && card}
          {email.composer && (
            <Composer
              draft=""
              inputRef={input}
              onDraft={ignore}
              onSubmit={preventSubmit}
              onFiles={ignore}
              filesAllowed={appearance.visitorFiles}
            />
          )}
        </EmailSlot>
        <Branding />
      </section>
      {/* A hidden launcher draws nothing, and the operator app says so. */}
      {launcher !== "hidden" && <Launcher kind={launcher} title={say("title")} nudge={false} />}
    </div>
  );
}

/** Draws the preview in `shadow`, again on each call. */
export function renderPreview(shadow: ShadowRoot, props: PreviewProps): void {
  if (shadow.adoptedStyleSheets.length === 0) {
    shadow.adoptedStyleSheets = [CSS, LAUNCHER_CSS, PREVIEW_CSS].map((text) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      return sheet;
    });
  }
  const host = shadow.host as HTMLElement;
  const { appearance } = props;
  paintColors(host.style, appearance);
  host.style.setProperty("--d-radius", `${appearance.radius}px`);
  host.setAttribute("data-side", appearance.position);
  host.setAttribute("data-theme", props.theme);
  render(<Preview {...props} />, shadow);
}

/** Removes the preview from `shadow`, which stops its animations. */
export function clearPreview(shadow: ShadowRoot): void {
  render(null, shadow);
}
