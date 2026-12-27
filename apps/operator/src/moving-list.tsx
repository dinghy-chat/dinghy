/** @jsxImportSource react */
import { Component, createRef, type ReactNode } from "react";
import { endFades, glide, type Places, placesOf } from "./motion.ts";

interface Props {
  className: string;
  /** The rows' keys, in order. */
  ids: string[];
  /** What the list is narrowed to. Another choice shows other rows at once, with no motion. */
  view?: string;
  children: ReactNode;
}

/** A list whose rows glide when one of them comes, goes or changes place. */
export class MovingList extends Component<Props, unknown, Places | null> {
  private readonly list = createRef<HTMLUListElement>();

  override getSnapshotBeforeUpdate({ ids, view }: Props) {
    const { props, list } = this;
    const isSame = view !== props.view || ids.join() === props.ids.join();
    return isSame || list.current === null ? null : placesOf(list.current);
  }

  override componentDidUpdate({ view }: Props, _state: unknown, places: Places | null) {
    const list = this.list.current;
    if (list === null) return;
    if (places !== null) glide(list, places);
    else if (view !== this.props.view) endFades(list);
  }

  override render() {
    return (
      <ul ref={this.list} className={this.props.className}>
        {this.props.children}
      </ul>
    );
  }
}
