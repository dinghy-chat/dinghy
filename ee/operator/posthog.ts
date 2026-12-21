// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// A bundle of its own, `/assets/posthog.js`, which only Dinghy Cloud's app loads. It holds the
// session recorder too, so no script comes from another server.
import "posthog-js/dist/posthog-recorder.js";
import "posthog-js/dist/web-vitals.js";
import { posthog } from "posthog-js/dist/module.no-external.js";

export type { PostHog } from "posthog-js/dist/module.no-external.js";

Object.assign(window, { posthog });
