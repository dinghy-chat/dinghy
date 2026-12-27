// The public demo at dinghy.chat/demo: the inbox itself, on data that lives in the page. The API goes
// in before the app, which asks for its first page as it loads.
import "./demo-api.ts";
import { firstAddress } from "./demo-story.ts";
import { demoMode } from "./demo-strip.tsx";

demoMode.isOn = true;

// The app reads its screen from the address, and the page around it keeps its own. On a phone, an open
// chat covers the list, so the list comes first there.
history.replaceState(null, "", firstAddress(matchMedia("(min-width: 761px)").matches));
await import("./main.tsx");
