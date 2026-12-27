/** @jsxImportSource react */
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  BlockedVisitor,
  Me,
  Member,
  PendingInvite,
  Role,
  Usage,
  WorkspaceApi,
} from "./api.ts";
import { shortDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useAction } from "./load.ts";
import { MovingList } from "./moving-list.tsx";
import { Confirm, Menu, Select } from "./popup.tsx";
import { plural, type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import {
  AppLink,
  Avatar,
  Choices,
  CopyField,
  DeleteButton,
  DocLink,
  ErrorNote,
  Field,
  failureText,
  Modal,
  Page,
  PageRow,
  ROLE_TEXT,
  Tip,
} from "./ui.tsx";
import { visitorName } from "./visitor.ts";

const teamFailure = (failure: unknown) => failureText(failure, { 409: "lastOwner" });

/**
 * The team, its invites and blocked visitors, which load together, and any change to one reloads
 * them all. The members come from the app, which keeps them for the inbox too. Only owners and
 * admins read the invites and the blocked visitors.
 */
export function useTeam(
  api: WorkspaceApi,
  role: Role,
  members: Member[],
  onMembersChanged: () => void,
) {
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [blocked, setBlocked] = useState<BlockedVisitor[]>([]);
  const [moreBlocked, setMoreBlocked] = useState(false);
  const [blockedNote, setBlockedNote] = useState<TextId | null>(null);
  const loadingBlocked = useRef(false);
  const [note, setNote] = useState<TextId | null>(null);

  // Each load counts up, so an answer from an older load cannot overwrite a newer one.
  const loads = useRef(0);
  const loadBlocked = useCallback(
    async (offset: number) => {
      // Two clicks can arrive before a render. A full reload always supersedes the older page.
      if (offset > 0 && loadingBlocked.current) return;
      const id = loads.current;
      loadingBlocked.current = true;
      setBlockedNote(null);
      if (offset === 0) setMoreBlocked(false);
      try {
        const page = await api.blockedVisitors(offset);
        if (id !== loads.current) return;
        setBlocked((current) => (offset === 0 ? page.visitors : [...current, ...page.visitors]));
        setMoreBlocked(page.hasMore);
      } catch (failure) {
        if (id === loads.current) setBlockedNote(teamFailure(failure));
      } finally {
        if (id === loads.current) loadingBlocked.current = false;
      }
    },
    [api],
  );
  const loadOwn = useCallback(() => {
    const id = ++loads.current;
    if (role === "member") return;
    void loadBlocked(0);
    api.invites().then(
      (page) => {
        if (id === loads.current) setInvites(page.invites);
      },
      (failure: unknown) => {
        if (id === loads.current) setNote(teamFailure(failure));
      },
    );
  }, [api, role, loadBlocked]);
  useEffect(() => {
    loadOwn();
    return () => {
      // A later answer is for a page that is gone.
      loads.current += 1;
    };
  }, [loadOwn]);
  const load = () => {
    onMembersChanged();
    loadOwn();
  };

  const act = async (work: Promise<unknown>) => {
    setNote(null);
    try {
      await work;
    } catch (failure) {
      setNote(teamFailure(failure));
    }
    load();
  };

  return {
    members,
    invites,
    blocked,
    moreBlocked,
    blockedNote,
    note,
    setNote,
    load,
    loadMoreBlocked: () => loadBlocked(blocked.length),
    act,
  };
}

export type Team = ReturnType<typeof useTeam>;

const ROLES = ["owner", "admin", "member"] as const;

/** Who is about to leave or be removed, for the dialog that asks first. */
type Leaving = { member: Member; self: boolean };

const TWO_FACTOR_TEXT: Record<Member["twoFactor"], TextId> = {
  off: "teamTwoFactorOff",
  on: "teamTwoFactorOn",
  removal_requested: "teamTwoFactorRemoval",
};
/** The same, on a phone, where the cell's column is gone. Off shows nothing there. */
const TWO_FACTOR_PHONE_TEXT: Record<Member["twoFactor"], TextId | null> = {
  off: null,
  on: "teamTwoFactorOnPhone",
  removal_requested: "teamTwoFactorRemovalPhone",
};

/**
 * Resets a teammate's two-step sign-in. Every teammate it does not apply to shows the same tip, so
 * the button tells nothing about the teammate's other workspaces.
 */
function ResetTwoFactorButton({ member, onReset }: { member: Member; onReset(): void }) {
  const label = t("teamResetTwoFactor", { name: member.name });
  const blocked = !member.canResetTwoFactor;
  return (
    <Tip text={blocked ? t("teamResetTwoFactorBlocked") : label}>
      {(tipId) => (
        // Blocked, it stays focusable, so a keyboard reaches its tip too.
        <button
          type="button"
          className="icon-button quiet-danger"
          aria-label={label}
          aria-describedby={blocked ? tipId : undefined}
          aria-disabled={blocked}
          onClick={() => {
            if (!blocked) onReset();
          }}
        >
          <Icon name="lock" size={18} />
        </button>
      )}
    </Tip>
  );
}

function MemberRow({
  member,
  me,
  role,
  lastOwner,
  onRole,
  onRemove,
  onResetTwoFactor,
}: {
  member: Member;
  me: Me;
  role: Role;
  /** This member is the workspace's only owner. */
  lastOwner: boolean;
  onRole(role: Role): void;
  onRemove(self: boolean): void;
  onResetTwoFactor(): void;
}) {
  const self = member.id === me.id;
  const leaveBlocked = self && lastOwner;
  const phoneTwoFactor = TWO_FACTOR_PHONE_TEXT[member.twoFactor];
  const canRemove = self || role === "owner" || (role === "admin" && member.role === "member");
  const removeText = self ? t("leaveWorkspace") : t("removeMember", { name: member.name });
  return (
    <tr>
      <td>
        <div className="who-cell">
          <Avatar name={member.name} pictureUrl={member.pictureUrl} />
          <span className="who-lines">
            <strong>
              {member.name}
              {self && <span className="you">{t("you")}</span>}
            </strong>
            <span className="phone-only">{member.email}</span>
            <span>{t(member.away ? "teamAway" : "teamAvailable")}</span>
            {phoneTwoFactor !== null && <span className="phone-only">{t(phoneTwoFactor)}</span>}
          </span>
        </div>
      </td>
      <td className="email-cell">{member.email}</td>
      <td>
        {role === "owner" ? (
          <Select
            label={t("roleOf", { name: member.name })}
            value={member.role}
            className="role"
            disabled={lastOwner}
            choices={ROLES.map((one) => ({ value: one, label: t(ROLE_TEXT[one]) }))}
            onChange={onRole}
          />
        ) : (
          <span className="chip">{t(ROLE_TEXT[member.role])}</span>
        )}
      </td>
      <td className="two-factor-cell">{t(TWO_FACTOR_TEXT[member.twoFactor])}</td>
      <td className="end-cell">
        <Menu
          label={t("teamMemberActions", { name: member.name })}
          buttonClass="icon-button"
          items={[
            {
              label: t("teamCopyId"),
              lead: <Icon name="copy" size={16} />,
              onSelect: async () => {
                try {
                  await navigator.clipboard.writeText(member.id);
                  toast("copied");
                } catch {
                  toast("actionFailed", false);
                }
              },
            },
          ]}
        >
          <Icon name="dots" size={18} />
        </Menu>
        {role !== "member" && !self && member.twoFactor !== "off" && (
          <ResetTwoFactorButton member={member} onReset={onResetTwoFactor} />
        )}
        {canRemove && (
          <Tip text={leaveBlocked ? t("leaveBlockedTip") : removeText}>
            {(tipId) => (
              // Blocked, it stays focusable, so a keyboard reaches its tip too.
              <button
                type="button"
                className="icon-button quiet-danger"
                aria-label={removeText}
                aria-describedby={leaveBlocked ? tipId : undefined}
                aria-disabled={leaveBlocked}
                onClick={() => {
                  if (!leaveBlocked) onRemove(self);
                }}
              >
                <Icon name={self ? "exit" : "trash"} size={18} />
              </button>
            )}
          </Tip>
        )}
      </td>
    </tr>
  );
}

/** Days until a date, at least one, for "Pending · 6 days left". */
const daysLeft = (iso: string) =>
  Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

function InviteRow({ pending, onRevoke }: { pending: PendingInvite; onRevoke(): void }) {
  const days = daysLeft(pending.expiresAt);
  const pendingText = plural(days, "invitePendingOne", "invitePendingMany");
  const revokeText = t("inviteRevokeLabel", { email: pending.email });
  return (
    <tr>
      <td>
        <div className="who-cell">
          <Avatar name={pending.email} />
          <span className="who-lines">
            {/* No name until they join. The email column shows the email, except in a narrow pane. */}
            <span className="chip warn">{pendingText}</span>
            <span className="phone-only">{pending.email}</span>
          </span>
        </div>
      </td>
      <td className="email-cell">{pending.email}</td>
      <td>
        <span className="chip">{t(ROLE_TEXT[pending.role])}</span>
      </td>
      <td className="two-factor-cell" />
      <td className="end-cell">
        <DeleteButton label={revokeText} onClick={onRevoke} />
      </td>
    </tr>
  );
}

const INVITED_ROLES = [
  { value: "member", label: "roleMember" },
  { value: "admin", label: "roleAdmin" },
] as const;

const INVITED_ROLE_HELP: Record<"admin" | "member", TextId> = {
  member: "inviteMemberHelp",
  admin: "inviteAdminHelp",
};

/** The role for an invite, as two pills, with a line on what the picked one can do. */
function RolePicker({
  value,
  onChange,
}: {
  value: "admin" | "member";
  onChange(role: "admin" | "member"): void;
}) {
  const hintId = useId();
  return (
    <>
      <Choices
        label={t("inviteRole")}
        describedBy={hintId}
        value={value}
        options={INVITED_ROLES}
        onChange={onChange}
      />
      <p className="hint" id={hintId}>
        {t(INVITED_ROLE_HELP[value])}
      </p>
    </>
  );
}

/**
 * "Invite someone": an email and a role. With a mail server the invite goes by email. Without one,
 * the dialog shows a link to copy.
 */
export function InviteDialog({
  api,
  role,
  emailAvailable,
  email: firstEmail = "",
  onClose,
}: {
  api: WorkspaceApi;
  role: Role;
  /** The server sends email, so the invite goes by email. */
  emailAvailable: boolean;
  /** The email to start with, such as an imported teammate's. */
  email?: string;
  onClose(): void;
}) {
  const titleId = useId();
  const [email, setEmail] = useState(firstEmail);
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member");
  // After a send: the email it went to, and the link to hand out when the server sends no email.
  const [made, setMade] = useState<{ email: string; url: string | null } | null>(null);
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const created = await api.createInvite(email.trim(), inviteRole);
      const url =
        created.token === null
          ? null
          : new URL(`/invite?token=${encodeURIComponent(created.token)}`, location.origin).href;
      setMade({ email: created.email, url });
    } catch (failure) {
      setError(
        failureText(failure, {
          409: "inviteeIsMember",
          422: "inviteRejected",
          502: "inviteMailFailed",
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <form className="dialog-body" onSubmit={(event) => void send(event)}>
          {made?.url === null ? (
            <div className="success" role="status">
              <span className="success-icon">
                <Icon name="check" size={22} />
              </span>
              <h2 id={titleId}>{t("inviteSentTitle")}</h2>
              <p>
                <b>{made.email}</b> {t("inviteSentDays")}
              </p>
            </div>
          ) : (
            <h2 id={titleId}>{t("invitesTitle")}</h2>
          )}
          {made === null && (
            <p className="dialog-text">{t(emailAvailable ? "inviteHelpMail" : "inviteHelpLink")}</p>
          )}
          {made === null ? (
            <>
              <Field
                label={t("email")}
                type="email"
                required
                maxLength={254}
                autoComplete="off"
                autoFocus
                value={email}
                onChange={setEmail}
              />
              {role === "owner" ? (
                <RolePicker value={inviteRole} onChange={setInviteRole} />
              ) : (
                <p className="hint">{t("inviteMemberHelp")}</p>
              )}
            </>
          ) : made.url === null ? null : (
            <CopyField
              hint={t("inviteLink", { email: made.email })}
              label={t("inviteLinkLabel")}
              copyLabel={t("inviteLinkCopy")}
              value={made.url}
            />
          )}
          <ErrorNote text={error} />
          <div className={made?.url === null ? "dialog-actions centered" : "dialog-actions"}>
            {made === null ? (
              <>
                <button type="button" className="pill" onClick={close}>
                  {t("cancel")}
                </button>
                <button type="submit" className="pill dark" disabled={busy}>
                  {t(busy ? "inviteSending" : emailAvailable ? "inviteSend" : "inviteCreate")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="pill"
                  onClick={() => {
                    setMade(null);
                    setEmail("");
                  }}
                >
                  {t("inviteAnother")}
                </button>
                <button type="button" className="pill dark" onClick={close}>
                  {t("done")}
                </button>
              </>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}

/** The button in the Team page's title row. On a phone the short label keeps it in that row. */
function InviteButton({ onClick }: { onClick(): void }) {
  return (
    <button
      type="button"
      className="pill dark invite"
      aria-label={t("invitesTitle")}
      onClick={onClick}
    >
      <Icon name="plusBold" size={14} />
      <span className="long-text" aria-hidden="true">
        {t("invitesTitle")}
      </span>
      <span className="short-text" aria-hidden="true">
        {t("inviteShort")}
      </span>
    </button>
  );
}

export function TeamPage({
  upgrade,
  api,
  me,
  role,
  team,
  usage,
  emailAvailable,
  workspaceName,
  onLeft,
}: {
  api: WorkspaceApi;
  me: Me;
  role: Role;
  team: Team;
  upgrade: { hint: string; contact?: string } | null;
  /** On Dinghy Cloud, with pending invites counted. Null with no limits. */
  usage: Usage | null;
  /** The server sends email, so invites go by email. */
  emailAvailable: boolean;
  workspaceName: string;
  onLeft(): void;
}) {
  const [inviting, setInviting] = useState(false);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [revoking, setRevoking] = useState<PendingInvite | null>(null);
  const [resetting, setResetting] = useState<Member | null>(null);
  const owners = team.members.filter((member) => member.role === "owner").length;
  const lastOwner =
    owners === 1 && team.members.some((one) => one.id === me.id && one.role === "owner");
  const confirmLeave = async ({ member, self }: Leaving) => {
    setLeaving(null);
    if (self) {
      await api.removeMember(member.id).then(onLeft, (failure: unknown) => {
        team.setNote(teamFailure(failure));
      });
    } else {
      await team.act(api.removeMember(member.id));
    }
  };
  const manages = role !== "member";
  return (
    <Page
      title={t("pageTeam")}
      context={
        usage === null && !manages ? undefined : (
          <>
            {usage !== null &&
              `${t("teamUsage", { used: usage.operators.used, limit: usage.operators.limit })} `}
            {manages && <DocLink path="operator-guide#set-up-your-team" text="teamRolesLink" />}
          </>
        )
      }
      actions={
        upgrade?.contact ? (
          <a className="pill dark" href={`mailto:${upgrade.contact}`}>
            {t("contactUs")}
          </a>
        ) : upgrade !== null ? (
          <AppLink
            className="pill dark"
            href={`/settings/billing?workspace=${api.workspaceId}&compare`}
          >
            {t("comparePlans")}
          </AppLink>
        ) : manages ? (
          <InviteButton onClick={() => setInviting(true)} />
        ) : undefined
      }
    >
      {upgrade !== null && <p className="hint">{upgrade.hint}</p>}
      {role !== "owner" && (
        <p className="hint">{t(role === "admin" ? "teamAdminLimits" : "teamMemberLimits")}</p>
      )}
      <table className="members team-table">
        <thead>
          <tr>
            <th scope="col">{t("teamName")}</th>
            <th scope="col" className="email-cell">
              {t("email")}
            </th>
            <th scope="col">{t("teamRole")}</th>
            <th scope="col" className="two-factor-cell">
              {t("teamTwoFactor")}
            </th>
            <th scope="col" className="end-cell">
              <span className="visually-hidden">{t("teamActions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {manages &&
            team.invites.map((pending) => (
              <InviteRow key={pending.id} pending={pending} onRevoke={() => setRevoking(pending)} />
            ))}
          {team.members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              me={me}
              role={role}
              lastOwner={member.role === "owner" && owners === 1}
              onRole={(next) => void team.act(api.setRole(member.id, next))}
              onRemove={(self) => setLeaving({ member, self })}
              onResetTwoFactor={() => setResetting(member)}
            />
          ))}
        </tbody>
      </table>
      {lastOwner && (
        <p className="lock-note">
          <Icon name="lock" size={14} />
          {t("lastOwnerNote")}
        </p>
      )}
      <ErrorNote text={team.note} />
      {revoking !== null && (
        <Confirm
          title={t("inviteRevokeTitle", { email: revoking.email })}
          text={t("inviteRevokeText")}
          confirm={t("inviteRevokeYes")}
          cancel={t("inviteKeep")}
          onConfirm={() => {
            setRevoking(null);
            void team.act(api.revokeInvite(revoking.id));
          }}
          onCancel={() => setRevoking(null)}
        />
      )}
      {resetting !== null && (
        <Confirm
          title={t("teamResetTwoFactorTitle", { name: resetting.name })}
          text={t("teamResetTwoFactorText", { name: resetting.name })}
          confirm={t("teamResetTwoFactorYes")}
          onConfirm={() => {
            setResetting(null);
            void team.act(api.resetTwoFactor(resetting.id));
          }}
          onCancel={() => setResetting(null)}
        />
      )}
      {leaving !== null && (
        <Confirm
          title={
            leaving.self
              ? t("leaveTitle", { workspace: workspaceName })
              : t("removeTitle", { name: leaving.member.name })
          }
          text={leaving.self ? t("leaveText") : t("removeText")}
          confirm={leaving.self ? t("leaveYes") : t("removeYes")}
          onConfirm={() => void confirmLeave(leaving)}
          onCancel={() => setLeaving(null)}
        />
      )}
      {inviting && (
        <InviteDialog
          api={api}
          role={role}
          emailAvailable={emailAvailable}
          onClose={() => {
            setInviting(false);
            team.load();
          }}
        />
      )}
    </Page>
  );
}

export function BlockedRow({ api, team }: { api: WorkspaceApi; team: Team }) {
  const { busy, failure, run } = useAction(team.load);
  if (team.blocked.length === 0 && team.blockedNote === null && failure === null) return null;
  return (
    <PageRow title={t("blockedTitle")} help={t("blockedHelp")}>
      <MovingList className="item-list" ids={team.blocked.map((person) => person.id)}>
        {team.blocked.map((person) => (
          <li key={person.id}>
            <Avatar name={visitorName(person)} />
            <span className="who-lines">
              <strong>{visitorName(person)}</strong>
              <span>{t("blockedSince", { date: shortDate(person.blockedAt) })}</span>
            </span>
            <button
              type="button"
              className="pill small"
              disabled={busy}
              onClick={() => void run(() => api.unblockVisitor(person.id))}
            >
              {t("unblockVisitor")}
            </button>
          </li>
        ))}
      </MovingList>
      <ErrorNote text={failure ?? team.blockedNote} />
      {team.moreBlocked && (
        <button type="button" className="text-button" onClick={() => void team.loadMoreBlocked()}>
          {t("loadMore")}
        </button>
      )}
      <ErrorNote text={team.note} />
    </PageRow>
  );
}
