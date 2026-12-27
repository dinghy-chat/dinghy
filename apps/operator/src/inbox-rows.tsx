/** @jsxImportSource react */
import { Component, createRef, type ReactNode } from "react";
import type { Conversation } from "./api.ts";
import { endFades, glide, type Places, placesOf } from "./motion.ts";

interface Props {
  rows: Conversation[];
  /** The rows are a search's results, which change with no motion. */
  isSearch: boolean;
  searching: boolean;
  selecting: boolean;
  children: ReactNode;
}

type Anchor = { box: HTMLElement; row: Element; top: number };
type Before = { anchor: Anchor | null; places: Places | null };

/** Capture before React moves the keyed rows. The browser may anchor to the row that moved. */
export class InboxRows extends Component<Props, unknown, Before | null> {
  private readonly rows = createRef<HTMLUListElement>();

  override getSnapshotBeforeUpdate(previous: Props) {
    const list = this.rows.current;
    if (!list || previous.rows === this.props.rows) return null;
    return { anchor: this.anchorIn(list, previous), places: this.placesIn(list, previous) };
  }

  private anchorIn(list: HTMLElement, previous: Props): Anchor | null {
    const box = list.parentElement;
    if (!box || box.scrollTop === 0) return null;
    const top = box.getBoundingClientRect().top;
    const updated = new Map(this.props.rows.map((row) => [row.id, row.updatedAt]));
    const shown = Array.from(list.children).filter((row) => !row.matches(".leaving"));
    for (const [index, row] of shown.entries()) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom <= top) continue;
      if (bounds.top >= top + box.clientHeight) break;
      const item = previous.rows[index];
      if (item && updated.get(item.id) === item.updatedAt) return { box, row, top: bounds.top };
    }
    return null;
  }

  private placesIn(list: HTMLElement, previous: Props): Places | null {
    const { rows, isSearch } = this.props;
    // Another filter empties the list before its own rows come.
    if (isSearch || previous.isSearch || rows.length === 0 || previous.rows.length === 0)
      return null;
    const isSame =
      rows.length === previous.rows.length &&
      rows.every((row, index) => row.id === previous.rows[index]?.id);
    return isSame ? null : placesOf(list);
  }

  override componentDidUpdate(_previous: Props, _state: unknown, before: Before | null) {
    if (before === null) return;
    const { anchor, places } = before;
    // A glide that still runs adds the same distance to both places.
    if (anchor?.row.isConnected)
      anchor.box.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    const list = this.rows.current;
    if (list === null) return;
    if (places !== null) glide(list, places);
    else if (this.props.isSearch || this.props.rows.length === 0) endFades(list);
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
