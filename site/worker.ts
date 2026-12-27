/** The static files in site/public, with their _headers and _redirects. */
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const NOT_FOUND = `# Page not found

This page does not exist on dinghy.chat. Find the right one here:

- [Docs](https://dinghy.chat/docs/)
- [Every page, with a summary](https://dinghy.chat/llms.txt)
- [Sitemap](https://dinghy.chat/sitemap.xml)
`;

/** Whether an Accept header names Markdown, and ranks it at least as high as HTML. */
export function prefersMarkdown(accept: string | null): boolean {
  const quality = (type: string): number => {
    const entry = (accept ?? "")
      .toLowerCase()
      .split(",")
      .map((part) => part.split(";").map((piece) => piece.trim()))
      .find(([name]) => name === type);
    if (entry === undefined) return 0;
    const q = Number(entry.find((piece) => piece.startsWith("q="))?.slice(2) ?? 1);
    return Number.isNaN(q) ? 0 : q;
  };
  const markdown = quality("text/markdown");
  return markdown > 0 && markdown >= quality("text/html");
}

const withVary = (response: Response, status = response.status): Response => {
  const headers = new Headers(response.headers);
  headers.append("vary", "Accept");
  return new Response(response.body, { status, headers });
};

// Cloudflare calls this for the homepage and for a path with no file. Every other page is served
// without it, because static requests are free and calls to a Worker are not.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const file = (path: string) => env.ASSETS.fetch(new Request(new URL(path, request.url), request));
    const markdown = prefersMarkdown(request.headers.get("accept"));
    if (new URL(request.url).pathname === "/") {
      const page = withVary(await file(markdown ? "/llms.txt" : "/"));
      if (markdown) page.headers.set("content-type", "text/markdown; charset=utf-8");
      return page;
    }
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    // A plain GET, because a conditional one could answer 304.
    const page = withVary(await env.ASSETS.fetch(new Request(new URL("/404", request.url))), 404);
    page.headers.delete("etag");
    if (markdown) page.headers.set("content-type", "text/markdown; charset=utf-8");
    const body = request.method === "HEAD" ? null : markdown ? NOT_FOUND : page.body;
    return new Response(body, page);
  },
};
