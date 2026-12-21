/**
 * Whether a page matches a campaign's pattern, where `*` is any text. A path matches the page's path
 * and query on any site, and a full URL the whole address. Each part before the last takes its
 * first place, because a RegExp with many stars can block the page.
 */
export function matchesPattern(
  pattern: string,
  { pathname, search, href }: Pick<Location, "pathname" | "search" | "href">,
): boolean {
  const url = pattern[0] === "/" ? pathname + search : href;
  const parts = pattern.split("*");
  let at = 0;
  return (
    parts.every((part, index) => {
      // The last part takes its last place, so it can only end the address.
      const found = parts[index + 1] === undefined ? url.lastIndexOf(part) : url.indexOf(part, at);
      const fits = index ? found >= at : !found;
      at = found + part.length;
      return fits;
    }) && at === url.length
  );
}
