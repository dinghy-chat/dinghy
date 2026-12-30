/** @jsxImportSource react */
import { useState } from "react";
import type { SenderAddress, WorkspaceApi } from "./api.ts";
import { DnsRecordCard } from "./help-parts.tsx";
import { useAction, useLoad, usePolling } from "./load.ts";
import { Confirm } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, Field, PageRow, StatusNote } from "./ui.tsx";

const ADDRESS_MAX = 254;
const NAME_MAX = 100;
/** How often the page looks whether the server found the records. */
const WAITING_POLL_MS = 30_000;

type Sender = NonNullable<SenderAddress["sender"]>;

const STATUS: Record<Sender["status"], { chip: string; label: TextId; text: TextId }> = {
  waiting: { chip: "chip warn", label: "senderWaiting", text: "senderWaitingText" },
  ready: { chip: "chip open", label: "senderReady", text: "senderReadyText" },
  broken: { chip: "chip bad", label: "senderBroken", text: "senderBrokenText" },
};

/** An address on a subdomain of the team's site, such as support@chat.acme.com. */
function suggestedSender(allowedOrigins: string[]): string {
  const host = allowedOrigins
    .map((origin) => new URL(origin).hostname.replace(/^www\./, ""))
    .find((one) => /\.[a-z][a-z0-9-]*$/.test(one) && !one.endsWith(".localhost"));
  return host === undefined ? "" : `support@chat.${host}`;
}

function SetUp({
  suggestion,
  name,
  busy,
  onSetUp,
}: {
  suggestion: string;
  name: string;
  busy: boolean;
  onSetUp(address: string, name: string): void;
}) {
  // Null until someone types, so a suggestion that loads later still shows.
  const [typedAddress, setAddress] = useState<string | null>(null);
  const [typedName, setName] = useState<string | null>(null);
  const address = (typedAddress ?? suggestion).trim();
  const senderName = (typedName ?? name).trim();
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        onSetUp(address, senderName);
      }}
    >
      <Field
        label={t("senderAddress")}
        placeholder={t("senderAddressPlaceholder")}
        hint={t("senderAddressHint")}
        type="email"
        required
        maxLength={ADDRESS_MAX}
        spellCheck={false}
        autoComplete="off"
        value={typedAddress ?? suggestion}
        onChange={setAddress}
      />
      <Field
        label={t("senderName")}
        hint={t("senderNameHint")}
        required
        maxLength={NAME_MAX}
        autoComplete="off"
        value={typedName ?? name}
        onChange={setName}
      />
      <div className="actions">
        <button
          type="submit"
          className="pill dark"
          disabled={busy || address === "" || senderName === ""}
        >
          {t("senderSetUp")}
        </button>
      </div>
    </form>
  );
}

function Records({ sender }: { sender: Sender }) {
  return sender.records.map(({ type, host, value, priority, isFound }) => (
    <DnsRecordCard
      key={`${type} ${host}`}
      record={{ type, name: host, value }}
      priority={priority}
      isFound={isFound}
    />
  ));
}

/** The team's own address that emails to visitors come from. Hidden on a server without it. */
export function SenderAddressRow({
  api,
  workspaceName,
  allowedOrigins,
}: {
  api: WorkspaceApi;
  workspaceName: string;
  allowedOrigins: string[];
}) {
  const loaded = useLoad(() => api.senderAddress(), [api]);
  const { busy, failure, run } = useAction(undefined, { 400: "senderAddressInvalid" });
  const [isRemoving, setRemoving] = useState(false);
  const [isStillWaiting, setStillWaiting] = useState(false);
  const { data, setData, reload } = loaded;
  const sender = data?.sender ?? null;
  usePolling(reload, WAITING_POLL_MS, sender?.status === "waiting");
  if (data === null && loaded.failure === null) return null;
  if (data !== null && !data.isAvailable && sender === null) return null;

  const check = () =>
    void run(async () => {
      const next = await api.checkSenderAddress();
      setData(next);
      setStillWaiting(next.sender !== null && next.sender.status !== "ready");
    });
  const sendTest = () =>
    void run(async () => {
      await api.testSenderAddress();
      toast("senderTestSent");
    });
  const state = sender && STATUS[sender.status];
  return (
    <PageRow
      title={t("senderTitle")}
      help={t("senderHelp")}
      docs={[{ path: "operator-guide#sender-address", text: "senderDocs" }]}
    >
      <ErrorNote text={loaded.failure} />
      {data?.isRestricted && <ErrorNote text="senderRestricted" />}
      {data !== null && sender === null && (
        <SetUp
          suggestion={suggestedSender(allowedOrigins)}
          name={workspaceName}
          busy={busy}
          onSetUp={(address, name) =>
            void run(async () => setData(await api.createSenderAddress(address, name)))
          }
        />
      )}
      {sender !== null && state !== null && (
        <div className="stack">
          <p className="help-domain">
            <b>{sender.address}</b>
            <span className={state.chip}>{t(state.label)}</span>
          </p>
          <p className="hint">
            {t(state.text, { domain: sender.address.slice(sender.address.lastIndexOf("@") + 1) })}
          </p>
          {sender.status === "ready" ? (
            <details>
              <summary>{t("senderRecords")}</summary>
              <div className="stack">
                <Records sender={sender} />
              </div>
            </details>
          ) : (
            <Records sender={sender} />
          )}
          {isStillWaiting && sender.status !== "ready" && <StatusNote text="senderNotFound" />}
          <div className="actions">
            {sender.status !== "ready" ? (
              <button type="button" className="pill dark" disabled={busy} onClick={check}>
                {t("senderCheck")}
              </button>
            ) : (
              !data?.isRestricted && (
                <button type="button" className="pill" disabled={busy} onClick={sendTest}>
                  {t("senderTest")}
                </button>
              )
            )}
            <button
              type="button"
              className="pill danger-soft"
              disabled={busy}
              onClick={() => setRemoving(true)}
            >
              {t("senderRemove")}
            </button>
          </div>
        </div>
      )}
      {isRemoving && sender !== null ? (
        <Confirm
          title={t("senderRemoveTitle", { address: sender.address })}
          text={t("senderRemoveText")}
          confirm={t("senderRemove")}
          disabled={busy}
          onConfirm={() =>
            void run(async () => {
              setData(await api.deleteSenderAddress());
              setRemoving(false);
            })
          }
          onCancel={() => setRemoving(false)}
        >
          <ErrorNote text={failure} />
        </Confirm>
      ) : (
        <ErrorNote text={failure} />
      )}
    </PageRow>
  );
}
