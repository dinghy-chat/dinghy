/** @jsxImportSource react */
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type CodeLanguage, highlight } from "../../../packages/widget/src/highlight.ts";
import { type AgentClient, agentPrompt } from "./agent-prompt.ts";
import type { WorkspaceApi, WorkspaceSettings } from "./api.ts";
import { timeOrDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { Confirm } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  Choices,
  CopyButton,
  DeleteButton,
  ErrorNote,
  failureText,
  type Option,
  Page,
  PageRow,
} from "./ui.tsx";

/** The code's lines as text and colored spans. Each span's key is where it starts in the code. */
function codeNodes(value: string, language: CodeLanguage): ReactNode[] {
  const nodes: ReactNode[] = [];
  let at = 0;
  highlight(value, language).forEach((line, index) => {
    if (index > 0) {
      nodes.push("\n");
      at += 1;
    }
    for (const { kind, text } of line.tokens) {
      nodes.push(
        kind === null ? (
          text
        ) : (
          <span key={at} className={`code-${kind}`}>
            {text}
          </span>
        ),
      );
      at += text.length;
    }
  });
  return nodes;
}

/** Code to paste, colored as in the docs. Copy copies the exact text. */
export function CodeBlock({
  value,
  language,
  title,
}: {
  value: string;
  language: CodeLanguage;
  title: string;
}) {
  return (
    <div className="code-block">
      <div className="code-bar">
        <span>{title}</span>
        <CopyButton value={value} />
      </div>
      <pre>
        <code>{codeNodes(value, language)}</code>
      </pre>
    </div>
  );
}

const AGENT_CLIENTS: Option<AgentClient>[] = [
  { value: "claude", label: "agentClientClaude", icon: "terminal" },
  { value: "cursor", label: "agentClientCursor", icon: "cursorClick" },
  { value: "other", label: "agentClientOther" },
];

/**
 * The prompt with its command, its server address and the workspace's name in color. Where two
 * marked strings start at the same place, the longer one wins.
 */
function promptNodes(prompt: string, marked: string[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  let at = 0;
  while (at < prompt.length) {
    const next = marked
      .map((text) => ({ text, index: prompt.indexOf(text, at) }))
      .filter((found) => found.index >= 0)
      .sort((a, b) => a.index - b.index || b.text.length - a.text.length)[0];
    if (next === undefined) break;
    nodes.push(prompt.slice(at, next.index));
    nodes.push(
      <span key={next.index} className={next.text.startsWith('"') ? "code-attr" : "code-string"}>
        {next.text}
      </span>,
    );
    at = next.index + next.text.length;
  }
  nodes.push(prompt.slice(at));
  return nodes;
}

/** A prompt to paste into a coding agent, in its client's words, which installs the chat through MCP. */
function AgentRow({ workspace, waiting }: { workspace: string; waiting: boolean }) {
  const [client, setClient] = useState<AgentClient>("claude");
  // The code row below already says why nothing can be installed yet.
  if (waiting) return null;
  const prompt = agentPrompt(location.origin, workspace, client);
  const url = `${location.origin}/v1/mcp`;
  const marked = [`claude mcp add --transport http dinghy ${url}`, url, `"${workspace}"`];
  return (
    <PageRow
      title={t("agentTitle")}
      help={t("agentHelp")}
      docs={[{ path: "agents", text: "mcpDocsLink" }]}
    >
      <div className="agent-prompt">
        <Choices<AgentClient>
          label={t("agentClient")}
          value={client}
          options={AGENT_CLIENTS}
          onChange={setClient}
        />
        <pre className="prompt-text">{promptNodes(prompt, marked)}</pre>
        <CopyButton value={prompt} label={t("agentCopy")} text={t("agentCopy")} />
      </div>
    </PageRow>
  );
}

function SnippetRow({ publicKey, waiting }: { publicKey: string; waiting: boolean }) {
  // A workspace that waits for the cloud serves no widget, so its code would not work yet.
  if (waiting) {
    return (
      <PageRow title={t("snippetTitle")}>
        <p className="quiet">{t("snippetWaiting")}</p>
      </PageRow>
    );
  }
  // One line, as a developer pastes it. It scrolls sideways in its box instead of breaking.
  const snippet = `<script src="${location.origin}/widget/loader.js" data-key="${publicKey}" async></script>`;
  return (
    <PageRow
      title={t("snippetTitle")}
      help={t("snippetHelp")}
      docs={[
        { path: "add-to-your-site#add-the-tag", text: "installDocsLink" },
        { path: "add-to-your-site#change-how-it-looks", text: "appearanceDocsLink" },
      ]}
    >
      <CodeBlock value={snippet} language="html" title={t("codeHtml")} />
      <p className="hint">{t("snippetOverride")}</p>
    </PageRow>
  );
}

/** The browser's copy of the server's check, so a mistake shows under its own row before saving. */
function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

/**
 * The sites that may show the chat, as cards. Each add or remove saves at once. The field to add
 * one shows only after "Add a site".
 */
function OriginsRow({
  api,
  settings,
  onSaved,
}: {
  api: WorkspaceApi;
  settings: WorkspaceSettings;
  onSaved(saved: WorkspaceSettings): void;
}) {
  const sites = settings.allowedOrigins;
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // The operator asked for the field, so it takes the focus.
  useEffect(() => {
    if (adding) field.current?.focus();
  }, [adding]);

  const save = async (list: string[], done: TextId) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.setOrigins(list));
      toast(done);
      return true;
    } catch (failure) {
      setError(failureText(failure, { 400: "originsBad" }));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    const site = typed.trim();
    if (!isOrigin(site)) {
      setError("originsBadRow");
      return;
    }
    if (await save([...sites, site], "originsAdded")) {
      setTyped("");
      setAdding(false);
    }
  };
  const close = () => {
    setTyped("");
    setError(null);
    setAdding(false);
  };

  return (
    <PageRow title={t("originsTitle")} help={t("originsHelp")}>
      {sites.length === 0 && !adding && <p className="quiet">{t("originsNone")}</p>}
      {sites.length > 0 && (
        <ul className="sites">
          {sites.map((site) => (
            <li key={site} className="site-card">
              <span>{site}</span>
              <DeleteButton
                label={t("originsRemove", { site })}
                disabled={busy}
                onClick={() =>
                  void save(
                    sites.filter((one) => one !== site),
                    "originsRemoved",
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className="site-add" onSubmit={add} noValidate>
          <input
            ref={field}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.com"
            aria-label={t("originsNew")}
            aria-invalid={error === "originsBadRow"}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") close();
            }}
          />
          <div className="actions">
            <button type="submit" className="pill dark" disabled={busy || typed.trim() === ""}>
              {t("originsAddButton")}
            </button>
            <button type="button" className="pill" onClick={close}>
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="text-button" onClick={() => setAdding(true)}>
          <Icon name="plusBold" size={14} />
          {t("originsAdd")}
        </button>
      )}
      <ErrorNote text={error} />
    </PageRow>
  );
}

function SecretRow({
  api,
  settings,
  onSaved,
}: {
  api: WorkspaceApi;
  settings: WorkspaceSettings;
  onSaved(saved: WorkspaceSettings): void;
}) {
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TextId | null>(null);
  const rotate = async () => {
    setError(null);
    setBusy(true);
    try {
      onSaved(await api.rotateSecret());
      setShown(true);
      toast("secretReplaced");
      setConfirming(false);
    } catch (failure) {
      setError(failureText(failure, {}));
    } finally {
      setBusy(false);
    }
  };
  return (
    <PageRow
      title={t("secretTitle")}
      help={t("secretHelp")}
      docs={[{ path: "add-to-your-site#show-who-is-chatting", text: "secretDocsLink" }]}
    >
      <div className="copy-field">
        <input
          className="mono"
          readOnly
          aria-label={t("identitySecretLabel")}
          type={shown ? "text" : "password"}
          value={settings.signingSecret}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          className="icon-button"
          aria-label={shown ? t("secretHide") : t("secretShow")}
          title={shown ? t("secretHide") : t("secretShow")}
          onClick={() => setShown((current) => !current)}
        >
          <Icon name={shown ? "eyeOff" : "eye"} size={18} />
        </button>
        <CopyButton value={settings.signingSecret} label={t("secretCopy")} />
      </div>
      <button
        type="button"
        className="pill danger-soft"
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        {t("secretRotate")}
      </button>
      {confirming && (
        <Confirm
          title={t("secretConfirmTitle")}
          text={t("secretWarning")}
          confirm={t("secretConfirm")}
          disabled={busy}
          onConfirm={() => void rotate()}
          onCancel={() => setConfirming(false)}
        >
          <ErrorNote text={error} />
        </Confirm>
      )}
    </PageRow>
  );
}

function InstallStep({
  done,
  label,
  children,
}: {
  done: boolean;
  label: TextId;
  children?: ReactNode;
}) {
  return (
    <li>
      <span className={done ? "complete" : undefined}>
        <Icon name={done ? "check" : "clock"} size={16} />
      </span>
      <div>
        <strong>{t(label)}</strong>
        {children && <small>{children}</small>}
      </div>
    </li>
  );
}

function ConnectionRow({ api }: { api: WorkspaceApi }) {
  // Keep the last result visible while checking again.
  const [attempt, setAttempt] = useState(0);
  const { data, failure } = useLoad(async () => {
    const [status, steps] = await Promise.all([api.installCheck(), api.getStarted()]);
    // The server lists the most recently seen site first.
    const site = status.sites.find((row) => row.lastSeenAt !== null);
    return { attempt, site, seenAt: site?.lastSeenAt ?? status.widgetSeenAt, chat: steps.chat };
  }, [api, attempt]);
  const checking = failure === null && data?.attempt !== attempt;
  return (
    <PageRow title={t("installStatus")} help={t("installSeenHelp")}>
      <div className="install-check">
        <div aria-live="polite" aria-busy={checking}>
          {data && (
            <ul className="install-milestones">
              <InstallStep
                done={!!data.seenAt}
                label={data.seenAt ? "installLoaded" : "installNever"}
              >
                {data.seenAt ? (
                  <>
                    {data.site && <bdi>{data.site.origin}</bdi>}
                    <time dateTime={data.seenAt}>
                      {t(data.site ? "installLastSeen" : "installFirstSeen", {
                        time: timeOrDate(data.seenAt),
                      })}
                    </time>
                  </>
                ) : (
                  t("installVisit")
                )}
              </InstallStep>
              <InstallStep
                done={data.chat}
                label={data.chat ? "installReceived" : "installWaiting"}
              >
                {!data.chat && t("installTestHint")}
              </InstallStep>
            </ul>
          )}
          <ErrorNote text={failure} />
        </div>
        <button
          type="button"
          className="pill small"
          disabled={checking}
          onClick={() => setAttempt(attempt + 1)}
        >
          {t(checking ? "installChecking" : "installRefresh")}
        </button>
      </div>
    </PageRow>
  );
}

/**
 * Install: a prompt for a coding agent, the code, the sites that may show the chat, and the
 * optional identity secret.
 */
export function InstallPage({
  api,
  settings,
  workspaceName,
  waiting,
  onSaved,
}: {
  api: WorkspaceApi;
  settings: WorkspaceSettings;
  workspaceName: string;
  /** The workspace waits for the cloud to open, so its widget is off. */
  waiting: boolean;
  onSaved(saved: WorkspaceSettings): void;
}) {
  const [method, setMethod] = useState<"agent" | "manual">("manual");
  return (
    <Page title={t("pageInstall")} context={t("installContext")}>
      <ConnectionRow api={api} />
      <OriginsRow api={api} settings={settings} onSaved={onSaved} />
      {!waiting && (
        <div className="install-method">
          <Choices<typeof method>
            label={t("installMethod")}
            value={method}
            onChange={setMethod}
            options={[
              { value: "agent", label: "agentTitle", icon: "terminal" },
              { value: "manual", label: "snippetTitle", icon: "code" },
            ]}
          />
        </div>
      )}
      {!waiting && method === "agent" ? (
        <AgentRow workspace={workspaceName} waiting={waiting} />
      ) : (
        <SnippetRow publicKey={settings.publicKey} waiting={waiting} />
      )}
      <SecretRow api={api} settings={settings} onSaved={onSaved} />
    </Page>
  );
}
