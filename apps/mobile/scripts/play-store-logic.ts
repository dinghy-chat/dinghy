/// <reference types="node" />
// The parts of play-store.ts that need no network, so tests can cover them.
import { createHash, sign } from "node:crypto";

const TOKEN_LIFETIME_S = 60 * 60;
export const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";

export type ServiceAccount = {
  clientEmail: string;
  privateKey: string;
  privateKeyId: string;
  tokenUri: string;
};

/** The fields this script needs from a Google service account's JSON key. */
export function parseServiceAccount(json: string): ServiceAccount {
  const key = JSON.parse(json) as Record<string, unknown>;
  const field = (name: string) => {
    const value = key[name];
    if (typeof value !== "string" || value === "") {
      throw new Error(`The service account key has no ${name}. Download a new JSON key.`);
    }
    return value;
  };
  if (key.type !== "service_account") throw new Error("The JSON key is not a service account key.");
  return {
    clientEmail: field("client_email"),
    privateKey: field("private_key"),
    privateKeyId: field("private_key_id"),
    tokenUri: field("token_uri"),
  };
}

export function playJwtClaims(account: ServiceAccount, nowSeconds: number) {
  return {
    iss: account.clientEmail,
    scope: PLAY_SCOPE,
    aud: account.tokenUri,
    iat: nowSeconds,
    exp: nowSeconds + TOKEN_LIFETIME_S,
  };
}

/** An RS256 token that Google's token endpoint exchanges for an access token. */
export function signAssertion(account: ServiceAccount, nowMs: number) {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const header = encode({ alg: "RS256", kid: account.privateKeyId, typ: "JWT" });
  const input = `${header}.${encode(playJwtClaims(account, Math.floor(nowMs / 1000)))}`;
  const signature = sign("sha256", Buffer.from(input), account.privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

export function sha256(contents: Uint8Array) {
  return createHash("sha256").update(contents).digest("hex");
}

/** Google keeps images in upload order, so the same files in another order count as different. */
export function isSameImages(current: (string | undefined)[], wanted: string[]) {
  return current.length === wanted.length && current.every((hash, index) => hash === wanted[index]);
}

export type Track = {
  track: string;
  releases?: { versionCodes?: string[]; status?: string }[];
};

/** Why Google Play would refuse this version code, or null when it is above every release. */
export function versionCodeProblem(versionCode: number, tracks: Track[]) {
  const used = tracks.flatMap((track) =>
    (track.releases ?? []).flatMap((release) =>
      (release.versionCodes ?? []).map((code) => ({ track: track.track, code: Number(code) })),
    ),
  );
  const highest = used.reduce((top, item) => (item.code > top.code ? item : top), {
    track: "",
    code: 0,
  });
  if (versionCode > highest.code) return null;
  return `The bundle has versionCode ${versionCode}, but the ${highest.track} track already has ${highest.code}. Raise android.versionCode in app.config.js above ${highest.code} and build again.`;
}

export const RELEASE_STATUSES = ["draft", "completed"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

/** The one release the track gets. A never-published app accepts only a draft. */
export function trackRelease(versionCode: number, status: ReleaseStatus, notes: string | null) {
  return {
    versionCodes: [String(versionCode)],
    status,
    ...(notes ? { releaseNotes: [{ language: "en-US", text: notes }] } : {}),
  };
}

export type Options = {
  command: "check" | "push" | "upload" | "help";
  screenshots: string | null;
  isDryRun: boolean;
  aab: string | null;
  track: string;
  notes: string | null;
  status: ReleaseStatus;
};

/** The options each command takes, checked before any call to Google. */
const FLAGS = {
  check: ["--screenshots"],
  push: ["--screenshots", "--dry-run"],
  upload: ["--aab", "--track", "--notes", "--status"],
};
const VALUE_FLAGS = new Set(["--screenshots", "--aab", "--track", "--notes", "--status"]);

function isReleaseStatus(value: string): value is ReleaseStatus {
  return (RELEASE_STATUSES as readonly string[]).includes(value);
}

export function parseArgs(args: string[]): Options {
  const [command = "help", ...rest] = args;
  const options: Options = {
    command: "help",
    screenshots: null,
    isDryRun: false,
    aab: null,
    track: "internal",
    notes: null,
    status: "draft",
  };
  if (command === "check" || command === "push" || command === "upload") options.command = command;
  else if (command !== "help" && command !== "--help" && command !== "-h") {
    throw new Error(`Unknown command: ${command}`);
  }
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index] ?? "";
    if (options.command === "help" || !FLAGS[options.command].includes(flag)) {
      throw new Error(`${options.command} does not take ${flag}. Run help for the options.`);
    }
    if (flag === "--dry-run") options.isDryRun = true;
    else if (VALUE_FLAGS.has(flag)) {
      const value = rest[++index];
      if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value.`);
      if (flag === "--screenshots") options.screenshots = value;
      else if (flag === "--aab") options.aab = value;
      else if (flag === "--track") options.track = value;
      else if (flag === "--notes") options.notes = value;
      else if (isReleaseStatus(value)) options.status = value;
      else throw new Error(`--status takes ${RELEASE_STATUSES.join(" or ")}.`);
    }
  }
  if (options.command === "upload" && options.aab === null) throw new Error("upload needs --aab.");
  return options;
}
