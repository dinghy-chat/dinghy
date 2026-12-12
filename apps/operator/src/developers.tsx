/** @jsxImportSource react */
import { type ReactNode, useState } from "react";
import {
  type ApiKey,
  type ApiKeyPermission,
  type KeyAccess,
  type ListedWebhook,
  WEBHOOK_EVENTS,
  type Webhook,
  type WebhookDelivery,
  type WebhookEvent,
  type WebhookTest,
  type WorkspaceApi,
} from "./api.ts";
import { LEVEL_LABEL, LevelChoice, REPLY_MODES, ReplyModeChoice } from "./bots.tsx";
import { originLine } from "./consent.tsx";
import { MINUTE_MS } from "./format.ts";
import { Icon } from "./icons.tsx";
import { type Loaded, useAction, useLoad } from "./load.ts";
import { Confirm } from "./popup.tsx";
import { ListSkeleton } from "./skeleton.tsx";
import { plural, type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  CopyField,
  DeleteButton,
  ErrorNote,
  Field,
  FormDialog,
  failureText,
  Page,
  StatusNote,
  Switch,
} from "./ui.tsx";
import { ago, bare } from "./visitor.ts";

const MAX_WEBHOOKS = 5;
/** The server's limits on a key's name and a webhook's address. */
const API_KEY_NAME_MAX_LENGTH = 60;
const WEBHOOK_URL_MAX_LENGTH = 2000;

const EVENT_GROUPS = [
  "webhookConversations",
  "webhookMessages",
  "webhookBots",
  "webhookOutbound",
] as const;
type EventGroup = (typeof EVENT_GROUPS)[number];
const EVENT_DETAILS: Record<WebhookEvent, [EventGroup, TextId]> = {
  "conversation.created": ["webhookConversations", "webhookEventCreated"],
  "conversation.closed": ["webhookConversations", "webhookEventClosed"],
  "conversation.reopened": ["webhookConversations", "webhookEventReopened"],
  "conversation.assigned": ["webhookConversations", "webhookEventAssigned"],
  "conversation.labeled": ["webhookConversations", "webhookEventLabeled"],
  "message.created": ["webhookMessages", "webhookEventMessage"],
  "message.updated": ["webhookMessages", "webhookEventEdited"],
  "message.deleted": ["webhookMessages", "webhookEventDeleted"],
  "conversation.handoff": ["webhookBots", "webhookEventHandoff"],
  "conversation.given_back": ["webhookBots", "webhookEventGivenBack"],
  "draft.change_requested": ["webhookBots", "webhookEventChangeRequested"],
  "outbound_message.sent": ["webhookOutbound", "webhookEventOutboundSent"],
  "outbound_message.delivered": ["webhookOutbound", "webhookEventOutboundDelivered"],
  "outbound_message.read": ["webhookOutbound", "webhookEventOutboundRead"],
  "outbound_message.clicked": ["webhookOutbound", "webhookEventOutboundClicked"],
  "outbound_message.replied": ["webhookOutbound", "webhookEventOutboundReplied"],
  "outbound_message.dismissed": ["webhookOutbound", "webhookEventOutboundDismissed"],
  "outbound_message.cancelled": ["webhookOutbound", "webhookEventOutboundCancelled"],
  "outbound_message.expired": ["webhookOutbound", "webhookEventOutboundExpired"],
};

const DELIVERY_TEXT: Record<WebhookDelivery["status"], TextId> = {
  pending: "deliveryPending",
  sent: "deliverySent",
  failed: "deliveryFailed",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const day = (iso: string) =>
  new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });

/** A key or app used this recently shows its last use in green. */
const RECENT_USE_MS = 15 * MINUTE_MS;

/** Who made the key or approved the app, and when. */
function madeLine(key: ApiKey): string {
  const date = day(key.createdAt);
  const app = key.source === "oauth";
  return key.createdByName === null
    ? t(app ? "grantApproved" : "apiKeyMade", { date })
    : t(app ? "grantApprovedBy" : "apiKeyMadeBy", { name: key.createdByName, date });
}

/** A key's or an app's row: its mark, name, access, who made it and when it was last used. */
function KeyItem({
  apiKey,
  paused,
  tools,
  children,
}: {
  apiKey: ApiKey;
  paused: boolean;
  tools: ReactNode;
  children?: ReactNode;
}) {
  const app = apiKey.source === "oauth";
  const used = apiKey.lastUsedAt;
  const isRecent = used !== null && Date.now() - new Date(used).getTime() < RECENT_USE_MS;
  const origin = apiKey.client === null ? null : originLine(apiKey.client);
  return (
    <li className="item-row">
      <span className={app ? "item-ic client" : "item-ic bot"}>
        <Icon name={app ? "terminal" : "robot"} size={20} />
      </span>
      <div className="item-text">
        <strong className="item-name">{apiKey.name}</strong>
        <span className="item-line">
          <span className="lvl">{t(LEVEL_LABEL[apiKey.level])}</span>
          {paused && <span className="chip warn">{t("botsPausedTag")}</span>}
          <span>{accessLine(apiKey)}</span>
          <span className="sep" aria-hidden="true">
            ·
          </span>
          <span>{madeLine(apiKey)}</span>
          {origin !== null && (
            <>
              <span className="sep" aria-hidden="true">
                ·
              </span>
              <span>{origin}</span>
            </>
          )}
          <span className="sep" aria-hidden="true">
            ·
          </span>
          <span className={isRecent ? "active" : undefined}>
            {used === null ? t("apiKeyNeverUsed") : t("apiKeyUsed", { ago: ago(used) })}
          </span>
        </span>
      </div>
      <div className="item-tools">{tools}</div>
      {children}
    </li>
  );
}

/** A part of the page: a heading, one line on what it is for, an action, and its rows. */
function Section({
  title,
  help,
  action,
  children,
}: {
  title: string;
  help: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sec" aria-label={title}>
      <div className="sec-head">
        <div>
          <h3>{title}</h3>
          <p>{help}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A key's permissions, each with its switch's label and hint. */
const PERMISSIONS: { permission: ApiKeyPermission; label: TextId; hint: TextId }[] = [
  {
    permission: "send_as_member",
    label: "apiKeyMaySendAsMember",
    hint: "apiKeyMaySendAsMemberHint",
  },
  { permission: "send_email", label: "apiKeyMaySendEmail", hint: "apiKeyMaySendEmailHint" },
];

const NEW_KEY_ACCESS: KeyAccess = {
  level: "conversations",
  replyMode: "draft",
  rewritesDrafts: false,
  permissions: [],
};

/** How a key replies, then the permissions it has, for its row. */
function accessLine({ replyMode, permissions }: KeyAccess): string {
  const mode = REPLY_MODES.find((one) => one.value === replyMode);
  return [
    ...(mode === undefined ? [] : [t(mode.label)]),
    ...PERMISSIONS.filter((one) => permissions.includes(one.permission)).map((one) => t(one.label)),
  ].join(" · ");
}

/**
 * The controls for what a key may do, in the new key's form and in its Permissions dialog. A
 * connected app's level comes from its consent, so it shows only for a key made here.
 */
function AccessFields({
  access,
  hasLevel,
  onChange,
}: {
  access: KeyAccess;
  hasLevel: boolean;
  onChange(access: KeyAccess): void;
}) {
  return (
    <>
      {hasLevel && (
        <LevelChoice
          className="key-level"
          value={access.level}
          onChange={(level) => onChange({ ...access, level })}
        />
      )}
      <ReplyModeChoice
        className="key-level"
        value={access.replyMode}
        onChange={(replyMode) => onChange({ ...access, replyMode })}
      />
      <Switch
        label={t("apiKeyRewritesDrafts")}
        hint={t("apiKeyRewritesDraftsHint")}
        checked={access.rewritesDrafts}
        onChange={(rewritesDrafts) => onChange({ ...access, rewritesDrafts })}
      />
      {PERMISSIONS.map(({ permission, label, hint }) => (
        <Switch
          key={permission}
          label={t(label)}
          hint={t(hint)}
          checked={access.permissions.includes(permission)}
          onChange={(checked) =>
            onChange({
              ...access,
              permissions: [
                ...access.permissions.filter((one) => one !== permission),
                ...(checked ? [permission] : []),
              ],
            })
          }
        />
      ))}
    </>
  );
}

/** A key's or an app's permissions, in one dialog that saves them together. */
function PermissionsDialog({
  api,
  apiKey,
  onSaved,
  onClose,
}: {
  api: WorkspaceApi;
  apiKey: ApiKey;
  onSaved(key: ApiKey): void;
  onClose(): void;
}) {
  const app = apiKey.source === "oauth";
  const [access, setAccess] = useState<KeyAccess>(apiKey);
  const { busy, failure, run } = useAction(async () => {});
  return (
    <FormDialog
      title={t("apiKeyPermissionsTitle", { name: apiKey.name })}
      help={t("apiKeyPermissionsHelp")}
      failure={failure}
      submitLabel={t("save")}
      submitDisabled={busy}
      onSubmit={(close) =>
        void run(async () => {
          const { level, replyMode, rewritesDrafts, permissions } = access;
          onSaved(
            await api.updateApiKey(apiKey.id, {
              ...(!app && { level }),
              replyMode,
              rewritesDrafts,
              permissions,
            }),
          );
          toast("saved");
          close();
        })
      }
      onClose={onClose}
    >
      <div className="dialog-fields">
        <AccessFields access={access} hasLevel={!app} onChange={setAccess} />
      </div>
    </FormDialog>
  );
}

type CreatedKey = { id: string; name: string; token: string };

function NewKeyDialog({
  api,
  onCreated,
  onClose,
}: {
  api: WorkspaceApi;
  onCreated(key: CreatedKey): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [access, setAccess] = useState<KeyAccess>(NEW_KEY_ACCESS);
  const { busy, failure, run } = useAction(() => {});
  return (
    <FormDialog
      title={t("apiKeyNew")}
      failure={failure}
      submitLabel={t("apiKeyCreate")}
      submitDisabled={busy || name.trim() === ""}
      onSubmit={(close) =>
        void run(async () => {
          const key = await api.createApiKey(name.trim(), access);
          onCreated({ id: key.id, name: key.name, token: key.token });
          close();
        })
      }
      onClose={onClose}
    >
      <div className="dialog-fields">
        <Field
          data-autofocus
          label={t("apiKeyName")}
          hint={t("apiKeyNameHint")}
          placeholder={t("apiKeyNamePlaceholder")}
          maxLength={API_KEY_NAME_MAX_LENGTH}
          required
          autoComplete="off"
          value={name}
          onChange={setName}
        />
        <AccessFields access={access} hasLevel onChange={setAccess} />
      </div>
    </FormDialog>
  );
}

type LoadedKeys = Loaded<{ apiKeys: ApiKey[] }>;

/** A key's or an app's Permissions, and its Revoke or Disconnect, which asks first. */
function KeyTools({
  apiKey,
  onEdit,
  onRevoke,
}: {
  apiKey: ApiKey;
  onEdit(): void;
  onRevoke(): void;
}) {
  const app = apiKey.source === "oauth";
  return (
    <>
      <button
        type="button"
        className="pill small"
        aria-haspopup="dialog"
        aria-label={t("apiKeyPermissionsOf", { name: apiKey.name })}
        onClick={onEdit}
      >
        {t("apiKeyPermissions")}
      </button>
      <DeleteButton
        label={t(app ? "appDisconnectLabel" : "apiKeyRevokeLabel", { name: apiKey.name })}
        onClick={onRevoke}
      />
    </>
  );
}

/**
 * The keys of one source: the apps that owners and admins approved in the browser, or the keys made
 * here for a bot on a server, which this part also makes.
 */
function KeysSection({
  api,
  keys,
  paused,
  source,
}: {
  api: WorkspaceApi;
  keys: LoadedKeys;
  paused: boolean;
  source: ApiKey["source"];
}) {
  const app = source === "oauth";
  // The new key's token, shown once in the key's own row.
  const [made, setMade] = useState<CreatedKey | null>(null);
  const { busy, failure, run: act } = useAction(keys.reload);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  // The new key's form shows only once the owner asks for it.
  const [adding, setAdding] = useState(false);

  const revoke = (key: ApiKey) =>
    act(async () => {
      await api.revokeApiKey(key.id);
      setRevoking(null);
    });
  const saved = (changed: ApiKey) =>
    keys.setData(
      (current) =>
        current && {
          apiKeys: current.apiKeys.map((one) => (one.id === changed.id ? changed : one)),
        },
    );

  const list = (keys.data?.apiKeys ?? []).filter((key) => key.source === source);
  const newKey = (
    <button
      type="button"
      className="pill dark"
      aria-haspopup="dialog"
      onClick={() => {
        setMade(null);
        setAdding(true);
      }}
    >
      <Icon name="plusBold" size={14} />
      {t("apiKeyNew")}
    </button>
  );
  return (
    <Section
      title={t(app ? "appsTitle" : "apiKeysTitle")}
      help={t(app ? "appsHelp" : "apiKeysHelp")}
      action={app ? undefined : newKey}
    >
      {list.length === 0 && keys.data !== null ? (
        <p className="sec-empty">{t(app ? "appsNone" : "apiKeysNone")}</p>
      ) : (
        <ul className="items">
          {list.map((key) => (
            <KeyItem
              key={key.id}
              apiKey={key}
              paused={paused}
              tools={
                <KeyTools
                  apiKey={key}
                  onEdit={() => setEditing(key)}
                  onRevoke={() => setRevoking(key)}
                />
              }
            >
              {made?.id === key.id && (
                <CopyField
                  hint={t("shownOnce")}
                  label={t("apiKeyCopy", { name: made.name })}
                  value={made.token}
                />
              )}
            </KeyItem>
          ))}
        </ul>
      )}
      {adding && (
        <NewKeyDialog
          api={api}
          onCreated={(key) => {
            setMade(key);
            keys.reload();
          }}
          onClose={() => setAdding(false)}
        />
      )}
      <ErrorNote text={failure ?? keys.failure} />
      {editing !== null && (
        <PermissionsDialog
          api={api}
          apiKey={editing}
          onSaved={saved}
          onClose={() => setEditing(null)}
        />
      )}
      {revoking !== null && (
        <Confirm
          title={t(app ? "appDisconnectTitle" : "apiKeyRevokeTitle", { name: revoking.name })}
          text={t(app ? "appDisconnectText" : "apiKeyRevokeText")}
          confirm={t(app ? "appDisconnect" : "apiKeyRevoke")}
          disabled={busy}
          onConfirm={() => void revoke(revoking)}
          onCancel={() => setRevoking(null)}
        />
      )}
    </Section>
  );
}

/** Selection and expansion are independent. Changing a category keeps the API's event order. */
function EventPicker({
  events,
  onChange,
}: {
  events: WebhookEvent[];
  onChange(events: WebhookEvent[]): void;
}) {
  const [expanded, setExpanded] = useState<EventGroup[]>([]);
  const all = events.length === WEBHOOK_EVENTS.length;
  const choose = (kinds: WebhookEvent[], checked: boolean) =>
    onChange(
      WEBHOOK_EVENTS.filter((kind) => (kinds.includes(kind) ? checked : events.includes(kind))),
    );
  return (
    <fieldset className="events" aria-label={t("webhookEvents")}>
      <legend>
        {t("webhookEvents")}
        <button
          type="button"
          className="link event-all"
          onClick={() => onChange(all ? [] : [...WEBHOOK_EVENTS])}
        >
          {t(all ? "webhookClearAll" : "selectAll")}
        </button>
      </legend>
      <div className="event-groups">
        {EVENT_GROUPS.map((group) => {
          const kinds = WEBHOOK_EVENTS.filter((kind) => EVENT_DETAILS[kind][0] === group);
          const count = kinds.filter((kind) => events.includes(kind)).length;
          const open = expanded.includes(group);
          return (
            <div className="event-group" key={group}>
              <div className="event-head">
                <label className="event-option">
                  <input
                    type="checkbox"
                    aria-label={t(group)}
                    ref={(box) => {
                      if (box) box.indeterminate = count > 0 && count < kinds.length;
                    }}
                    checked={count === kinds.length}
                    onChange={(event) => choose(kinds, event.target.checked)}
                  />
                </label>
                <button
                  type="button"
                  className="event-expand"
                  aria-expanded={open}
                  onClick={() =>
                    setExpanded(
                      open ? expanded.filter((one) => one !== group) : [...expanded, group],
                    )
                  }
                >
                  {t(group)}
                  <span className="event-count">
                    {count} / {kinds.length}
                  </span>
                  <Icon name="chevron" size={15} />
                </button>
              </div>
              {open &&
                kinds.map((kind) => (
                  <label className="event-option" key={kind}>
                    <input
                      type="checkbox"
                      checked={events.includes(kind)}
                      onChange={(event) => choose([kind], event.target.checked)}
                    />
                    <span className="event-text">
                      {t(EVENT_DETAILS[kind][1])}
                      <code>{kind}</code>
                    </span>
                  </label>
                ))}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Up to this many events show by their code names in a webhook's row. More show as a count. */
const NAMED_EVENTS_MAX = 2;

function EventsSummary({ events }: { events: WebhookEvent[] }) {
  if (events.length > NAMED_EVENTS_MAX)
    return <span>{t("webhookEventCount", { count: events.length })}</span>;
  return <span className="hook-events">{events.join(", ")}</span>;
}

/** The text for a test send's result. */
function testResultText(result: WebhookTest): { ok: boolean; text: string } {
  if (result.delivered) return { ok: true, text: t("webhookTestOk", { status: result.status }) };
  if (result.status !== null) {
    return { ok: false, text: t("webhookTestStatus", { status: result.status }) };
  }
  return { ok: false, text: t("webhookTestError", { error: result.error }) };
}

/** When a delivery went, its attempts, and the last answer's status or error. */
function deliveryLine(row: WebhookDelivery): string {
  return [
    when(row.replayedAt ?? row.createdAt),
    plural(row.attempts, "deliveryAttemptOne", "deliveryAttempts"),
    row.lastStatus === null ? null : `HTTP ${row.lastStatus}`,
    row.lastError,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function DeliveryItem({ row, onReplay }: { row: WebhookDelivery; onReplay(): void }) {
  return (
    <li className="delivery">
      <span className={`chip${row.status === "failed" ? " warn" : ""}`}>
        {t(DELIVERY_TEXT[row.status])}
      </span>
      <code>{row.type}</code>
      {row.replayOf !== null && <span className="chip">{t("deliveryReplayed")}</span>}
      <span className="quiet">{deliveryLine(row)}</span>
      {/* A pending delivery still goes, so a replay would send it twice. */}
      {row.status !== "pending" && (
        <button
          type="button"
          className="pill small delivery-replay"
          aria-label={t("deliveryReplayLabel", {
            type: row.type,
            date: when(row.replayedAt ?? row.createdAt),
          })}
          onClick={onReplay}
        >
          {t("deliveryReplay")}
        </button>
      )}
      {row.responseExcerpt !== null && (
        <details className="excerpt">
          <summary>{t("deliveryExcerpt")}</summary>
          <pre>{row.responseExcerpt}</pre>
        </details>
      )}
    </li>
  );
}

function Deliveries({
  api,
  webhookId,
  onReplay,
}: {
  api: WorkspaceApi;
  webhookId: string;
  onReplay(): void;
}) {
  const deliveries = useLoad(() => api.webhookDeliveries(webhookId), [api, webhookId]);
  const [failure, setFailure] = useState<TextId | null>(null);
  const rows = deliveries.data?.deliveries ?? null;
  const replay = (deliveryId: string) => {
    setFailure(null);
    api.replayDelivery(webhookId, deliveryId).then(
      () => {
        toast("deliveryReplayDone");
        deliveries.reload();
        onReplay();
      },
      (error: unknown) => setFailure(failureText(error, {})),
    );
  };
  if (deliveries.failure !== null) return <ErrorNote text={deliveries.failure} />;
  if (rows === null) return <ListSkeleton />;
  if (rows.length === 0) return <p className="quiet">{t("deliveriesNone")}</p>;
  return (
    <>
      <ul className="deliveries" aria-label={t("deliveriesTitle")}>
        {rows.map((row) => (
          <DeliveryItem key={row.id} row={row} onReplay={() => replay(row.id)} />
        ))}
      </ul>
      <ErrorNote text={failure} />
    </>
  );
}

type Asking = { kind: "rotate" | "delete"; hook: Webhook } | null;

/** Actions that use the saved webhook, even while the operator chooses events. */
function WebhookActions({
  onReplay,
  api,
  hook,
  onAsk,
}: {
  api: WorkspaceApi;
  hook: Webhook;
  onReplay(): void;
  onAsk(asking: Asking): void;
}) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [failure, setFailure] = useState<TextId | null>(null);
  const [showing, setShowing] = useState(false);
  const [testing, setTesting] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setFailure(null);
    try {
      await work();
    } catch (error) {
      setFailure(failureText(error, { 400: "webhookBadUrl" }));
    }
  };
  return (
    <>
      <div className="hook-actions">
        <button
          type="button"
          className="pill small"
          disabled={testing}
          onClick={() => {
            setTesting(true);
            setResult(null);
            void run(async () => setResult(testResultText(await api.testWebhook(hook.id)))).finally(
              () => setTesting(false),
            );
          }}
        >
          {testing ? t("webhookTesting") : t("webhookTest")}
        </button>
        <button
          type="button"
          className="pill small"
          aria-expanded={showing}
          onClick={() => setShowing((current) => !current)}
        >
          {t(showing ? "deliveriesHide" : "deliveriesShow")}
        </button>
        <button
          type="button"
          className="pill small"
          onClick={() => onAsk({ kind: "rotate", hook })}
        >
          {t("webhookRotate")}
        </button>
        <DeleteButton
          label={t("webhookDeleteLabel", { url: hook.url })}
          onClick={() => onAsk({ kind: "delete", hook })}
        />
      </div>
      {result !== null && (
        <p className={result.ok ? "note" : "bad"} role="status">
          {result.text}
        </p>
      )}
      <ErrorNote text={failure} />
      {showing && (
        <>
          <Deliveries api={api} webhookId={hook.id} onReplay={onReplay} />
          <p className="hint">{t("deliveriesNote")}</p>
        </>
      )}
    </>
  );
}

function WebhookDialog({
  api,
  hook,
  onReplay,
  onAsk,
  onSave,
  onClose,
}: {
  api: WorkspaceApi;
  hook: Webhook | null;
  onReplay(): void;
  onAsk(asking: Asking): void;
  onSave(url: string, events: WebhookEvent[]): Promise<void>;
  onClose(): void;
}) {
  const [url, setUrl] = useState(hook?.url ?? "");
  const [events, setEvents] = useState<WebhookEvent[]>(hook?.events ?? [...WEBHOOK_EVENTS]);
  const { busy, failure, run } = useAction(() => {}, { 400: "webhookBadUrl", 409: "webhookLimit" });
  return (
    <FormDialog
      title={t(hook === null ? "webhookNew" : "webhookEditTitle")}
      failure={failure}
      submitLabel={t(hook === null ? "webhookAdd" : "save")}
      submitDisabled={
        busy ||
        url.trim() === "" ||
        events.length === 0 ||
        (events.length === hook?.events.length &&
          events.every((kind) => hook.events.includes(kind)))
      }
      onSubmit={(close) =>
        void run(async () => {
          await onSave(url.trim(), events);
          close();
        })
      }
      onClose={onClose}
    >
      <div className="dialog-fields">
        {hook === null ? (
          <Field
            data-autofocus
            label={t("webhookUrl")}
            hint={t("webhookUrlHint")}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            required
            maxLength={WEBHOOK_URL_MAX_LENGTH}
            value={url}
            onChange={setUrl}
          />
        ) : (
          <>
            <strong className="hook-url">{hook.url}</strong>
            <WebhookActions api={api} hook={hook} onReplay={onReplay} onAsk={onAsk} />
          </>
        )}
        <EventPicker events={events} onChange={setEvents} />
        {hook === null && <p className="hint">{t("webhookVerifyNote")}</p>}
      </div>
    </FormDialog>
  );
}

/** A webhook's row: its address, events and who added it, its switch, and Edit. */
function WebhookItem({
  api,
  hook,
  onChanged,
  onEdit,
}: {
  api: WorkspaceApi;
  hook: ListedWebhook;
  onChanged(hook: Webhook): void;
  onEdit(): void;
}) {
  const latest = hook.latestDelivery;
  const [failure, setFailure] = useState<TextId | null>(null);
  return (
    <li className="item-row hook">
      <span className="item-ic">
        <Icon name="webhook" size={20} />
      </span>
      <div className="item-text">
        <strong className="item-name" title={hook.url}>
          {bare(hook.url)}
        </strong>
        <span className="item-line">
          {latest === null ? (
            t("deliveriesNone")
          ) : (
            <>
              <span className={latest.status === "failed" ? "chip warn" : "chip"}>
                {t(DELIVERY_TEXT[latest.status])}
              </span>
              <time dateTime={latest.at}>{when(latest.at)}</time>
              {latest.lastStatus !== null && <span>{`HTTP ${latest.lastStatus}`}</span>}
            </>
          )}
        </span>
        <span className="item-line">
          <EventsSummary events={hook.events} />
          {hook.createdBy !== null && (
            <>
              <span className="sep" aria-hidden="true">
                ·
              </span>
              <span>
                {t(hook.createdBy.kind === "key" ? "webhookByKey" : "webhookByOperator", {
                  name: hook.createdBy.name,
                })}
              </span>
            </>
          )}
        </span>
      </div>
      <div className="item-tools">
        <label className="check hook-switch">
          <span className="visually-hidden">{t("webhookEnabledLabel", { url: hook.url })}</span>
          <input
            type="checkbox"
            checked={hook.enabled}
            onChange={(event) => {
              const enabled = event.target.checked;
              setFailure(null);
              api
                .changeWebhook(hook.id, { enabled })
                .then(onChanged, (error: unknown) => setFailure(failureText(error, {})));
            }}
          />
        </label>
        <button
          type="button"
          className="pill small"
          aria-haspopup="dialog"
          aria-label={t("webhookEditLabel", { url: hook.url })}
          onClick={onEdit}
        >
          {t("webhookEdit")}
        </button>
      </div>
      <ErrorNote text={failure} />
    </li>
  );
}

/** Owners and admins send the workspace's events to their own servers. */
function WebhooksSection({ api }: { api: WorkspaceApi }) {
  const loaded = useLoad(() => api.webhooks(), [api]);
  const [editing, setEditing] = useState<Webhook | "new" | null>(null);
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null);
  const { busy, failure, setFailure, run: act } = useAction(loaded.reload);
  const [asking, setAsking] = useState<Asking>(null);
  const hooks = loaded.data?.webhooks ?? [];
  const changed = (updated: Webhook) =>
    loaded.setData(
      (current) =>
        current && {
          webhooks: current.webhooks.map((one) =>
            one.id === updated.id ? { ...one, ...updated } : one,
          ),
        },
    );

  const confirmAsked = (current: NonNullable<Asking>) =>
    act(async () => {
      if (current.kind === "rotate") {
        const rotated = await api.rotateWebhookSecret(current.hook.id);
        setSecret({ url: rotated.url, secret: rotated.secret });
      } else {
        await api.deleteWebhook(current.hook.id);
        if (secret?.url === current.hook.url) setSecret(null);
      }
      setAsking(null);
      setEditing(null);
    });

  const isFull = hooks.length >= MAX_WEBHOOKS;
  const newHook = (
    <button
      type="button"
      className="pill"
      aria-haspopup="dialog"
      onClick={() => {
        setSecret(null);
        setEditing("new");
      }}
    >
      <Icon name="plusBold" size={14} />
      {t("webhookNew")}
    </button>
  );
  return (
    <Section
      title={t("webhooksTitle")}
      help={t("webhooksHelp")}
      action={isFull ? undefined : newHook}
    >
      {hooks.length === 0 && loaded.data !== null ? (
        <p className="sec-empty">{t("webhooksNone")}</p>
      ) : (
        <ul className="items">
          {hooks.map((hook) => (
            <WebhookItem
              key={hook.id}
              api={api}
              hook={hook}
              onEdit={() => setEditing(hook)}
              onChanged={changed}
            />
          ))}
        </ul>
      )}
      {secret !== null && (
        <CopyField
          hint={t("shownOnce")}
          label={t("webhookSecretCopy", { url: secret.url })}
          value={secret.secret}
        />
      )}
      {isFull && <StatusNote text="webhookLimit" />}
      {editing !== null && (
        <WebhookDialog
          api={api}
          hook={editing === "new" ? null : editing}
          onReplay={loaded.reload}
          onAsk={(question) => {
            setFailure(null);
            setAsking(question);
          }}
          onSave={async (url, events) => {
            if (editing === "new") {
              const made = await api.createWebhook(url, events);
              setSecret({ url: made.url, secret: made.secret });
              loaded.reload();
            } else {
              changed(await api.changeWebhook(editing.id, { events }));
              toast("saved");
            }
          }}
          onClose={() => setEditing(null)}
        />
      )}
      <ErrorNote text={loaded.failure} />
      {asking !== null && (
        <Confirm
          title={t(asking.kind === "rotate" ? "webhookRotateTitle" : "webhookDeleteTitle", {
            url: asking.hook.url,
          })}
          text={t(asking.kind === "rotate" ? "webhookRotateText" : "webhookDeleteText")}
          confirm={t(asking.kind === "rotate" ? "webhookRotate" : "webhookDelete")}
          disabled={busy}
          onConfirm={() => void confirmAsked(asking)}
          onCancel={() => setAsking(null)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      )}
    </Section>
  );
}

/** "1 connected app, 2 API keys", with each count in its own words. */
function countLine(keys: ApiKey[]): string {
  const apps = keys.filter((key) => key.source === "oauth").length;
  const made = keys.length - apps;
  return t("botsCount", {
    apps: plural(apps, "botsCountAppOne", "botsCountApps"),
    keys: plural(made, "botsCountKeyOne", "botsCountKeys"),
  });
}

/**
 * How many bots can answer, whether they are paused and by whom, and one switch that stops every
 * key and connected app from replying, for owners and admins.
 */
function BotsStatus({
  keys,
  paused,
  pausedBy,
  onChange,
}: {
  keys: ApiKey[] | null;
  paused: boolean;
  pausedBy: string | null;
  onChange: ((paused: boolean) => void) | null;
}) {
  return (
    <section className={paused ? "status-card paused" : "status-card"} aria-label={t("botsTitle")}>
      <span className="status-art">
        <Icon name="robot" size={30} />
        {paused && (
          <span className="status-badge">
            <Icon name="pause" size={12} />
          </span>
        )}
      </span>
      <div>
        <h3>
          {keys === null ? t("botsTitle") : countLine(keys)}
          {paused && (
            <span className="state-tag">
              <span className="state-dot" />
              {t("botsPausedTag")}
            </span>
          )}
        </h3>
        <p>
          {t(paused ? "botsPausedHelp" : "botsRunningHelp")}
          {paused && pausedBy !== null && (
            <>
              {" "}
              <b>{t("botsPausedBy", { name: pausedBy })}.</b>
            </>
          )}
        </p>
      </div>
      <label className="check big-switch">
        <input
          type="checkbox"
          checked={paused}
          disabled={onChange === null}
          onChange={(event) => onChange?.(event.target.checked)}
        />
        <small>{t("botsPauseToggle")}</small>
      </label>
    </section>
  );
}

/** API & webhooks: what lets other software read and answer chats, or hear about them. */
export function DevelopersPage({
  api,
  botsPaused,
  botsPausedBy,
  onBotsPaused,
}: {
  api: WorkspaceApi;
  botsPaused: boolean;
  /** Who paused the bots, or null. */
  botsPausedBy: string | null;
  /** Pauses or resumes every bot. Null for a member. */
  onBotsPaused: ((paused: boolean) => void) | null;
}) {
  const keys = useLoad(() => api.apiKeys(), [api]);
  const setupFirst = !botsPaused && keys.data?.apiKeys.length === 0;
  const status = (
    <BotsStatus
      keys={keys.data?.apiKeys ?? null}
      paused={botsPaused}
      pausedBy={botsPausedBy}
      onChange={onBotsPaused}
    />
  );
  return (
    <Page title={t("pageDevelopers")} context={t("developersContext")}>
      {!setupFirst && status}
      <KeysSection api={api} keys={keys} paused={botsPaused} source="static" />
      <KeysSection api={api} keys={keys} paused={botsPaused} source="oauth" />
      {setupFirst && status}
      <WebhooksSection api={api} />
    </Page>
  );
}
