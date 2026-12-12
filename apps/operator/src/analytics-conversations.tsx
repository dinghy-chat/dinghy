/** @jsxImportSource react */
import { useId, useState } from "react";
import type { ReportFilter, WorkspaceApi } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { RowsSkeleton } from "./skeleton.tsx";
import { t } from "./text.ts";
import { Avatar, Loading, Modal } from "./ui.tsx";
import { avatarLetters, visitorName } from "./visitor.ts";

export function ReportConversations({
  api,
  filter,
  title,
  onClose,
}: {
  api: WorkspaceApi;
  filter: ReportFilter;
  title: string;
  onClose(): void;
}) {
  const titleId = useId();
  const [pages, setPages] = useState([0]);
  const offset = pages.at(-1) ?? 0;
  const { data, failure } = useLoad(
    async () => ({ offset, ...(await api.reportConversations(filter, offset)) }),
    [api, filter, offset],
  );
  const zone = filter.group === "campaign" ? "UTC" : filter.tz;
  const date = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "short",
  });
  const current = data?.offset === offset ? data : null;
  return (
    <Modal className="dialog report-dialog" labelledBy={titleId} onClose={onClose}>
      {(close) => (
        <div className="dialog-body">
          <header className="report-heading">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="icon-button" aria-label={t("close")} onClick={close}>
              <Icon name="close" size={18} />
            </button>
            <p>
              {filter.group === "campaign"
                ? t("reportCampaignPeriod")
                : t("reportPeriod", {
                    days: filter.days,
                    zone,
                    at: date.format(new Date(filter.asOf)),
                  })}
            </p>
          </header>
          {current === null ? (
            <Loading failure={failure}>
              <RowsSkeleton count={3} />
            </Loading>
          ) : current.rows.length === 0 ? (
            <p className="note">{t("reportNone")}</p>
          ) : (
            <div className="report-list">
              {current.rows.map((row) => {
                const visitor = {
                  id: row.visitorId,
                  name: row.name || null,
                  email: null,
                  userId: null,
                };
                const name = visitorName(visitor);
                return (
                  <a
                    key={row.id}
                    href={`/?workspace=${api.workspaceId}&conversation=${row.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Avatar name={name} letters={avatarLetters(visitor)} />
                    <span className="report-person">
                      <b>{name}</b>
                      <time dateTime={row.createdAt}>{date.format(new Date(row.createdAt))}</time>
                    </span>
                    <span className={row.status === "closed" ? "chip" : "chip open"}>
                      {t(row.status === "closed" ? "closed" : "open")}
                    </span>
                    <Icon name="arrowUpRight" size={16} />
                  </a>
                );
              })}
            </div>
          )}
          {current && (current.rows.length > 0 || offset > 0) && (
            <footer className="report-footer">
              <span>{t("reportNewTab")}</span>
              {offset > 0 && (
                <button
                  type="button"
                  className="pill small"
                  onClick={() => setPages(pages.slice(0, -1))}
                >
                  {t("reportPrevious")}
                </button>
              )}
              {current.more && (
                <button
                  type="button"
                  className="pill small"
                  onClick={() => setPages([...pages, offset + current.rows.length])}
                >
                  {t("reportNext")}
                </button>
              )}
            </footer>
          )}
        </div>
      )}
    </Modal>
  );
}
