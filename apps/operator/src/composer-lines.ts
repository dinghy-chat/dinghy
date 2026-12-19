import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";

interface ParagraphLine {
  nodes: ProseMirrorNode[];
  from: number;
  to: number;
}

/**
 * Splits paragraphs that contain hard breaks around the selection so a list or code block applies
 * only to the selected lines. Shift+Enter puts hard breaks inside one paragraph, so without this
 * turning selected lines into a list wraps the whole paragraph.
 */
export function splitSelectedLines(tr: Transaction, eachLine: boolean): boolean {
  const { doc, selection } = tr;
  const { from: origFrom, to: origTo, empty } = selection;
  const { paragraph, hardBreak, listItem } = doc.type.schema.nodes;
  if (!paragraph || !hardBreak) return false;

  const targets: { node: ProseMirrorNode; pos: number }[] = [];
  doc.nodesBetween(origFrom, origTo, (node, pos) => {
    if (node.type === listItem) return false;
    if (node.type !== paragraph) return undefined;
    let hasBreak = false;
    node.forEach((child) => {
      if (child.type === hardBreak) hasBreak = true;
    });
    if (hasBreak) targets.push({ node, pos });
    return false;
  });
  if (targets.length === 0) return false;

  let selFrom = origFrom;
  let selTo = origTo;
  let changed = false;

  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const target = targets[index];
    if (target === undefined) continue;
    const { node, pos } = target;
    const oldSize = node.nodeSize;
    const lines: ParagraphLine[] = [{ nodes: [], from: pos + 1, to: pos + 1 }];
    node.forEach((child, offset) => {
      const childPos = pos + 1 + offset;
      if (child.type === hardBreak) {
        const next = childPos + child.nodeSize;
        lines.push({ nodes: [], from: next, to: next });
      } else {
        const current = lines[lines.length - 1];
        if (current !== undefined) {
          current.nodes.push(child);
          current.to = childPos + child.nodeSize;
        }
      }
    });

    let first = -1;
    let last = -1;
    if (empty) {
      first = lines.findIndex((line) => origFrom >= line.from && origFrom <= line.to);
      last = first;
    } else {
      lines.forEach((line, lineIndex) => {
        if (line.nodes.length > 0 && origFrom < line.to && origTo > line.from) {
          if (first === -1) first = lineIndex;
          last = lineIndex;
        }
      });
      if (first === -1) {
        lines.forEach((line, lineIndex) => {
          if (line.nodes.length === 0 && line.from >= origFrom && line.to <= origTo) {
            if (first === -1) first = lineIndex;
            last = lineIndex;
          }
        });
      }
    }
    if (first === -1) continue;

    const beforeLines = lines.slice(0, first);
    while (beforeLines.length > 0 && beforeLines[beforeLines.length - 1]?.nodes.length === 0) {
      beforeLines.pop();
    }
    const afterLines = lines.slice(last + 1);
    while (afterLines.length > 0 && afterLines[0]?.nodes.length === 0) afterLines.shift();
    const selectedLines = lines.slice(first, last + 1);

    const joinLines = (group: ParagraphLine[]): ProseMirrorNode => {
      const children: ProseMirrorNode[] = [];
      group.forEach((line, lineIndex) => {
        if (lineIndex > 0) children.push(hardBreak.create());
        children.push(...line.nodes);
      });
      return paragraph.create(node.attrs, children);
    };

    const nonEmptySelected = selectedLines.filter((line) => line.nodes.length > 0);
    const firstSelected = selectedLines[0];
    if (firstSelected === undefined) continue;
    const picked = eachLine
      ? nonEmptySelected.length > 0
        ? nonEmptySelected
        : [firstSelected]
      : selectedLines;

    const selectedNodes = eachLine
      ? picked.map((line) => paragraph.create(node.attrs, line.nodes))
      : [joinLines(selectedLines)];

    const beforeNode = beforeLines.length > 0 ? joinLines(beforeLines) : null;
    const afterNode = afterLines.length > 0 ? joinLines(afterLines) : null;
    const onlyNode = selectedNodes[0];
    if (
      beforeNode === null &&
      afterNode === null &&
      selectedNodes.length === 1 &&
      onlyNode?.eq(node)
    ) {
      continue;
    }

    const replacement: ProseMirrorNode[] = [
      ...(beforeNode ? [beforeNode] : []),
      ...selectedNodes,
      ...(afterNode ? [afterNode] : []),
    ];
    const newSize = replacement.reduce((sum, one) => sum + one.nodeSize, 0);
    const delta = newSize - oldSize;
    tr.replaceWith(pos, pos + oldSize, replacement);
    changed = true;

    const selectedStartPos = pos + (beforeNode?.nodeSize ?? 0);
    const selectedFirstContent = selectedStartPos + 1;
    const selectedEndPos =
      selectedStartPos + selectedNodes.reduce((sum, one) => sum + one.nodeSize, 0);

    const firstPicked = picked[0];
    const lastPicked = picked[picked.length - 1];
    const lastSelectedNode = selectedNodes[selectedNodes.length - 1];
    if (firstPicked === undefined || lastPicked === undefined || lastSelectedNode === undefined) {
      continue;
    }
    const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

    if (origFrom >= pos && origFrom < pos + oldSize) {
      const maxFrom = eachLine
        ? firstPicked.to - firstPicked.from
        : lastPicked.to - firstPicked.from;
      selFrom = selectedFirstContent + clamp(origFrom - firstPicked.from, maxFrom);
    } else if (origFrom >= pos + oldSize) {
      selFrom += delta;
    }

    if (origTo > pos && origTo <= pos + oldSize) {
      if (eachLine) {
        const lastNodeContent = selectedEndPos - lastSelectedNode.nodeSize + 1;
        selTo = lastNodeContent + clamp(origTo - lastPicked.from, lastPicked.to - lastPicked.from);
      } else {
        const maxTo = lastPicked.to - firstPicked.from;
        selTo = selectedFirstContent + clamp(origTo - firstPicked.from, maxTo);
      }
    } else if (origTo > pos + oldSize) {
      selTo += delta;
    }
  }

  if (changed) {
    const backward = selection.anchor > selection.head;
    tr.setSelection(
      TextSelection.create(tr.doc, backward ? selTo : selFrom, backward ? selFrom : selTo),
    );
  }
  return changed;
}
