import type { ReactNode } from "react";
import { Text, type TextStyle } from "react-native";
import { wordRanges } from "../../operator/src/find.ts";

/** Words to mark in a text, and how a match looks. */
export type Marked = { words: string; style: TextStyle };

/** The text with each occurrence of the words in a nested Text of the marked style. */
export function markedParts(text: string, marked: Marked | null, key: string): ReactNode[] {
  if (marked === null) return [text];
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of wordRanges(text, marked.words)) {
    parts.push(
      text.slice(from, start),
      <Text key={`${key}@${start}`} style={marked.style}>
        {text.slice(start, end)}
      </Text>,
    );
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}
