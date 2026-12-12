/** @jsxImportSource react */
import { Component, createRef, type ReactNode } from "react";
import type { Conversation } from "./api.ts";

interface Props {
  rows: Conversation[];
  searching: boolean;
  selecting: boolean;
  children: ReactNode;
}

type Anchor = { box: HTMLElement; row: Element; top: number };

/** Capture before React moves the keyed rows. The browser may anchor to the row that moved. */
export class InboxRows extends Component<Props, unknown, Anchor | null> {
  private readonly rows = createRef<HTMLUListElement>();

  override getSnapshotBeforeUpdate(previous: Props) {
    const list = this.rows.current;
    const box = list?.parentElement;
    if (!list || !box || box.scrollTop === 0 || previous.rows === this.props.rows) return null;
    const top = box.getBoundingClientRect().top;
    const updated = new Map(this.props.rows.map((row) => [row.id, row.updatedAt]));
    for (const [index, row] of Array.from(list.children).entries()) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom <= top) continue;
      if (bounds.top >= top + box.clientHeight) break;
      const item = previous.rows[index];
      if (item && updated.get(item.id) === item.updatedAt) return { box, row, top: bounds.top };
    }
    return null;
  }

  override componentDidUpdate(_previous: Props, _state: unknown, anchor: Anchor | null) {
    if (anchor?.row.isConnected) {
      anchor.box.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    }
  }

  override render() {
    const { searching, selecting, children } = this.props;
    return (
      <ul ref={this.rows} className={selecting ? "rows selecting" : "rows"} aria-busy={searching}>
        {children}
      </ul>
    );
  }
}
