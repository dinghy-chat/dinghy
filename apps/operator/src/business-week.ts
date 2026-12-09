// A day of the business hours, apart from the page, so a test reads it without a browser.

export type Range = [string, string];

/** A time input has no 24:00, which ends a range that runs until midnight. */
export const END_OF_DAY = "24:00";
const BREAK_MINUTES = 60;
// A shorter range has no room for a break with an open hour on each side.
const BREAK_ROOM_MINUTES = 180;
const DAY_MINUTES = 1440;

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const timeOf = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * The day with one more break of an hour: in the middle of its longest range, on the hour, or
 * after its last range when none has the room. Null when the day has no room for either.
 */
export function withBreak(ranges: Range[]): Range[] | null {
  const lengths = ranges.map(([start, end]) => minutesOf(end) - minutesOf(start));
  const longest = lengths.indexOf(Math.max(...lengths));
  const range = ranges[longest];
  if (range === undefined) return null;
  if ((lengths[longest] ?? 0) >= BREAK_ROOM_MINUTES) {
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
  const back = minutesOf(ranges.at(-1)?.[1] ?? END_OF_DAY) + BREAK_MINUTES;
  return back < DAY_MINUTES ? [...ranges, [timeOf(back), END_OF_DAY]] : null;
}
