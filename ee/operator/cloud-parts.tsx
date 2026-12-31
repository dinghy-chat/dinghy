// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
/** @jsxImportSource react */
import type { ReactNode } from "react";
import { percent, shareOf } from "../../apps/operator/src/stat.tsx";
import { t } from "../../apps/operator/src/text.ts";
import type { CloudReport as ServerReport } from "../server/admin-report.ts";

/** A server type as its JSON arrives: each date is a string. */
type Json<T> = T extends Date
  ? string
  : T extends (infer Item)[]
    ? Json<Item>[]
    : T extends object
      ? { [Key in keyof T]: Json<T[Key]> }
      : T;

export type { CloudPerson } from "../server/admin-report.ts";
export type CloudReport = Json<ServerReport>;
export type Customer = CloudReport["teams"][number];
export type CloudDay = CloudReport["now"];

/** "$9", "−$9", or "$7.50" for an amount with cents. */
export const usd = (amount: number) =>
  `${amount < 0 ? "−" : ""}$${Math.abs(amount).toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

/** A value the server keeps as `too_expensive`, as "Too expensive". */
export function words(value: string): string {
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The customers by a key, the largest group first. */
export function groups<Key>(
  teams: Customer[],
  keyOf: (team: Customer) => Key,
): [Key, Customer[]][] {
  const found = new Map<Key, Customer[]>();
  for (const team of teams) {
    const group = found.get(keyOf(team));
    if (group === undefined) found.set(keyOf(team), [team]);
    else group.push(team);
  }
  return [...found].sort(([, a], [, b]) => b.length - a.length);
}

/** Parts of a whole: each count and its share, over one bar. */
export function Shares({ rows }: { rows: { label: string; count: number; total: number }[] }) {
  return (
    <ol className="outcomes">
      {rows.map(({ label, count, total }) => (
        <li key={label}>
          <span className="outcome-label">{label}</span>
          <span className="share-count">
            {t("cloudOf", { count, total })}
            <span>{total === 0 ? "—" : percent(shareOf(count, total))}</span>
          </span>
          <span className="share-track" aria-hidden="true">
            <span style={{ width: `${shareOf(count, total) * 100}%` }} />
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A table of numbers, whose first cell names its row. */
export function NumberTable({
  label,
  head,
  rows,
}: {
  label: string;
  head: string[];
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    <div className="table-scroll">
      <table className="members number-table" aria-label={label}>
        <thead>
          <tr>
            {head.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, cells: [name, ...cells] }) => (
            <tr key={key}>
              <th scope="row">{name}</th>
              {cells.map((cell, index) => (
                <td key={head[index + 1]}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
