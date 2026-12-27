// A day of the business hours, apart from the page, so a test reads it without a browser.

export type Range = [string, string];

const BREAK_MINUTES = 60;
// A shorter range is too short to split around a break.
const BREAK_ROOM_MINUTES = 180;

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const timeOf = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * The day with one more break of an hour, in the middle of its longest range, on the hour. Null
 * when no range has the room.
 */
export function withBreak(ranges: Range[]): Range[] | null {
  const lengths = ranges.map(([start, end]) =>
    start && end ? minutesOf(end) - minutesOf(start) : 0,
  );
  const longest = lengths.indexOf(Math.max(...lengths));
  const range = ranges[longest];
  if (range === undefined || (lengths[longest] ?? 0) < BREAK_ROOM_MINUTES) return null;
  const middle = (minutesOf(range[0]) + minutesOf(range[1])) / 2;
  const leaves = Math.floor((middle - BREAK_MINUTES / 2) / 60) * 60;
  return ranges.flatMap((one, at) =>
    at === longest
      ? [
          [range[0], timeOf(leaves)],
          [timeOf(leaves + BREAK_MINUTES), range[1]],
        ]
      : [one],
  );
}
