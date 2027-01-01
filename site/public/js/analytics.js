// Page views, clicks and session replays on dinghy.chat go to Dinghy's PostHog project, in the EU.
// PostHog's cookie is on dinghy.chat and its subdomains, so the cloud app continues the same visit.
// PostHog's own script reads this stub's `_i` list when it loads, so the site needs no inline snippet.
const HOST = "https://eu.i.posthog.com";
// A replay would include the demo's frame, and its page says that nothing typed there leaves the browser.
const RECORDS_REPLAY = !location.pathname.startsWith("/demo");

// The Cloud admin's browser shares this opt-out with the app, including in tabs already open.
if (!document.cookie.split("; ").includes("dinghy_analytics=0")) {
  window.posthog = Object.assign([], {
    capture: (...args) => window.posthog.push(["capture", ...args]),
    people: [],
    _i: [
      [
        "phc_ktU9amrfggazFmzQgjR6oikS6eEbY45GarENts85wF2E",
        {
          api_host: HOST,
          opt_out_capturing_persistence_type: "cookie",
          consent_persistence_name: "dinghy_analytics",
          person_profiles: "identified_only",
          disable_surveys: true,
          disable_session_recording: !RECORDS_REPLAY,
        },
        "posthog",
      ],
    ],
  });
  const script = document.createElement("script");
  script.src = `${HOST.replace(".i.posthog.com", "-assets.i.posthog.com")}/static/array.js`;
  script.async = true;
  script.crossOrigin = "anonymous";
  document.head.append(script);

  // Back can show a page as the visitor left it, without a load. PostHog records no new copy of it, so
  // the replay would draw its changes on the page the visitor came from. A restart records a copy.
  addEventListener("pageshow", (event) => {
    if (!event.persisted || !RECORDS_REPLAY) return;
    window.posthog.stopSessionRecording?.();
    window.posthog.startSessionRecording?.();
  });
}

document.addEventListener("click", (event) => {
  const link = event.target instanceof Element && event.target.closest("a[href]");
  if (!(link instanceof HTMLAnchorElement)) return;
  const target = new URL(link.href);
  if (target.origin === "https://app.dinghy.chat" && target.pathname === "/signup") {
    // Carry only a category through the email link, even when it opens on another device.
    const host = document.referrer ? new URL(document.referrer).hostname : "";
    const section = location.pathname.split("/")[1];
    let source = section ? "site" : "home";
    if (["docs", "blog", "demo", "pricing"].includes(section)) source = section;
    if (section === "compare") source = "comparison";
    if (host && !["dinghy.chat", "app.dinghy.chat"].includes(host)) {
      if (host === "github.com") source = "github";
      else if (/(^|\.)(google|bing|duckduckgo)\./.test(host)) source = "search";
      else source = "external";
    }
    target.searchParams.set("from", source);
    link.href = target.href;
    window.posthog?.capture("cloud signup clicked", { page_path: location.pathname });
  }
  if (
    target.origin === location.origin &&
    target.pathname === "/docs/self-hosting" &&
    location.pathname !== target.pathname
  ) {
    window.posthog?.capture("self-host guide clicked", { page_path: location.pathname });
  }
});
