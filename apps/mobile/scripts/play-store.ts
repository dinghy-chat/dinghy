/// <reference types="node" />
// Sets up the Dinghy Chat listing on Google Play and uploads release bundles. Run
// `node apps/mobile/scripts/play-store.ts` for the commands. The App content forms stay in Play
// Console: see apps/mobile/STORE.md.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PLAY_LISTING, PLAY_SLIDES } from "../store/listing.ts";
import { type FieldStatus, fieldStatus, pngSize } from "./app-store-logic.ts";
import {
  isSameImages,
  type Options,
  PLAY_SCOPE,
  parseArgs,
  parseServiceAccount,
  sha256,
  signAssertion,
  type Track,
  trackRelease,
  versionCodeProblem,
} from "./play-store-logic.ts";

const USAGE = `Usage: node apps/mobile/scripts/play-store.ts <command> [options]

Commands:
  check                    Compare Google Play with store/listing.ts and the composed art.
                           Exits 1 when something is missing or differs.
    --screenshots <dir>    Defaults to apps/mobile/store/output/composed/android-phone.
  push                     Write the contact details, the listing and the images that differ,
                           then commit.
    --screenshots <dir>    As for check.
    --dry-run              Print every write and make none.
  upload                   Upload a bundle and set it as the track's release, then commit.
    --aab <path>           Required.
    --track <name>         Defaults to internal.
    --notes <text>         The en-US release notes.
    --status <status>      draft (the default) or completed. An app that was never
                           published accepts only draft.

Environment:
  PLAY_SERVICE_ACCOUNT_KEY   The service account's JSON key, from Infisical prod. Required.`;

const PACKAGE_NAME = "chat.dinghy.operator";
const API_ORIGIN = "https://androidpublisher.googleapis.com";
const APP_PATH = `/androidpublisher/v3/applications/${PACKAGE_NAME}`;
const MOBILE_DIR = join(import.meta.dirname, "..");
const DEFAULT_ART_DIR = join(MOBILE_DIR, "store", "output", "composed", "android-phone");
/** The images Google Play shows, with the files store-screenshots.ts composes for each. */
const IMAGES = [
  { type: "icon", files: ["icon-512.png"], width: 512, height: 512 },
  { type: "featureGraphic", files: ["feature-graphic.png"], width: 1024, height: 500 },
  {
    type: "phoneScreenshots",
    files: PLAY_SLIDES.map((slide) => `${slide.name}.png`),
    width: 1080,
    height: 1920,
  },
] as const;

const appConfig = createRequire(import.meta.url)("../app.config.js") as {
  android: { package: string };
};

type Json = Record<string, unknown>;
type Api = Awaited<ReturnType<typeof createApi>>;
type Body = { json: unknown } | { bytes: Buffer; contentType: string };

async function accessToken() {
  const key = process.env.PLAY_SERVICE_ACCOUNT_KEY;
  if (!key) throw new Error("Set PLAY_SERVICE_ACCOUNT_KEY. STORE.md says where it lives.");
  const account = parseServiceAccount(key);
  const response = await fetch(account.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signAssertion(account, Date.now()),
    }),
  });
  const result = (await response.json()) as { access_token?: string; error_description?: string };
  if (!response.ok || !result.access_token) {
    throw new Error(
      `Google refused the service account (${response.status}): ${result.error_description ?? "no reason given"}. Check that it has access to the app in Play Console and the ${PLAY_SCOPE} scope.`,
    );
  }
  return result.access_token;
}

async function createApi(isDryRun: boolean) {
  const token = await accessToken();

  async function request(method: string, path: string, body?: Body, isUpload = false) {
    const url = `${API_ORIGIN}${isUpload ? "/upload" : ""}${APP_PATH}${path}`;
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "json" in body ? "application/json" : body.contentType } : {}),
      },
      ...(body
        ? { body: "json" in body ? JSON.stringify(body.json) : Uint8Array.from(body.bytes) }
        : {}),
    });
    const text = await response.text();
    if (response.status === 404 && method === "GET") return null;
    if (!response.ok) throw new Error(`${method} ${path} failed with ${response.status}.\n${text}`);
    return text ? (JSON.parse(text) as Json) : null;
  }

  return {
    isDryRun,
    get: (path: string) => request("GET", path),
    /** A write inside the edit. It is printed, and a dry run makes none. */
    async send(method: "PUT" | "PATCH" | "DELETE", path: string, json?: unknown) {
      console.log(
        `${isDryRun ? "  would" : " "} ${method} ${path}${json ? ` ${JSON.stringify(json)}` : ""}`,
      );
      if (!isDryRun) await request(method, path, json === undefined ? undefined : { json });
    },
    async upload(path: string, bytes: Buffer, contentType: string, label: string) {
      console.log(
        `${isDryRun ? "  would" : " "} upload ${label} (${bytes.byteLength} bytes) to ${path}`,
      );
      if (isDryRun) return null;
      return request("POST", `${path}?uploadType=media`, { bytes, contentType }, true);
    },
    /** Opens an edit. Google applies nothing in it until commit. */
    async openEdit() {
      const edit = await request("POST", "/edits", { json: {} });
      if (typeof edit?.id !== "string") throw new Error("Google Play returned no edit.");
      return edit.id;
    },
    async commit(editId: string) {
      console.log(`${isDryRun ? "  would" : " "} commit edit`);
      if (!isDryRun) await request("POST", `/edits/${editId}:commit`);
      return !isDryRun;
    },
    deleteEdit: (editId: string) => request("DELETE", `/edits/${editId}`),
  };
}

/** Runs `work` in a new edit and deletes the edit unless `work` committed it. */
async function inEdit(api: Api, work: (editId: string) => Promise<boolean>) {
  const editId = await api.openEdit();
  let isCommitted = false;
  try {
    isCommitted = await work(editId);
  } finally {
    if (!isCommitted) await api.deleteEdit(editId);
  }
}

function composedImages(dir: string) {
  return IMAGES.map(({ type, files, width, height }) => ({
    type,
    files: files.map((fileName) => {
      const path = join(dir, fileName);
      if (!existsSync(path)) throw new Error(`Missing ${path}. Compose the store art first.`);
      const contents = readFileSync(path);
      const size = pngSize(contents);
      if (size.width !== width || size.height !== height) {
        throw new Error(`${fileName} is ${size.width}x${size.height}, not ${width}x${height}.`);
      }
      return { fileName, contents, hash: sha256(contents) };
    }),
  }));
}

/** The sha256 of each image Google Play has of this type, in its order. */
async function imageHashes(api: Api, editId: string, type: string) {
  const result = await api.get(`/edits/${editId}/listings/${PLAY_LISTING.language}/${type}`);
  const images = (result?.images ?? []) as { sha256?: string }[];
  return images.map((image) => image.sha256);
}

const wantedDetails = {
  defaultLanguage: PLAY_LISTING.language,
  contactEmail: PLAY_LISTING.contactEmail,
  contactWebsite: PLAY_LISTING.contactWebsite,
};
const wantedListing = {
  title: PLAY_LISTING.title,
  shortDescription: PLAY_LISTING.shortDescription,
  fullDescription: PLAY_LISTING.fullDescription,
};

function changedFields(wanted: Record<string, string>, current: Json | null) {
  return Object.keys(wanted).filter((name) => current?.[name] !== wanted[name]);
}

// check

type Row = { label: string; status: FieldStatus; detail: string };

function compare(label: string, wanted: unknown, actual: unknown): Row {
  const status = fieldStatus(wanted, actual);
  return { label, status, detail: status === "differs" ? `has ${JSON.stringify(actual)}` : "" };
}

async function checkRows(api: Api, editId: string, options: Options) {
  const details = await api.get(`/edits/${editId}/details`);
  const listing = await api.get(`/edits/${editId}/listings/${PLAY_LISTING.language}`);
  const rows: Row[] = [
    ...Object.entries(wantedDetails).map(([name, value]) => compare(name, value, details?.[name])),
    ...Object.entries(wantedListing).map(([name, value]) => compare(name, value, listing?.[name])),
  ];
  const dir = options.screenshots ?? DEFAULT_ART_DIR;
  const images = existsSync(dir) ? composedImages(dir) : null;
  for (const { type, files } of IMAGES) {
    const current = await imageHashes(api, editId, type);
    const wanted = images?.find((image) => image.type === type)?.files.map((file) => file.hash);
    const detail = `${current.length} on Google Play, ${files.length} wanted`;
    if (!wanted)
      rows.push({
        label: type,
        status: "missing",
        detail: `${detail}; no composed files in ${dir}`,
      });
    else
      rows.push({ label: type, status: isSameImages(current, wanted) ? "ok" : "differs", detail });
  }
  return rows;
}

function printRows(rows: Row[]) {
  const width = Math.max(...rows.map((row) => row.label.length));
  for (const row of rows) {
    console.log(
      `${row.label.padEnd(width)}  ${row.status}${row.detail ? `  (${row.detail})` : ""}`,
    );
  }
  const different = rows.filter((row) => row.status !== "ok");
  console.log(
    different.length === 0
      ? "\nGoogle Play matches the listing."
      : `\nDifferent: ${different.map((row) => row.label).join(", ")}.`,
  );
  return different.length === 0;
}

// push

async function push(api: Api, options: Options) {
  const dir = options.screenshots ?? DEFAULT_ART_DIR;
  const isSkippingImages = api.isDryRun && !existsSync(dir);
  const images = isSkippingImages ? [] : composedImages(dir);
  await inEdit(api, async (editId) => {
    const details = await api.get(`/edits/${editId}/details`);
    if (changedFields(wantedDetails, details).length > 0) {
      await api.send("PATCH", `/edits/${editId}/details`, wantedDetails);
    }
    const listingPath = `/edits/${editId}/listings/${PLAY_LISTING.language}`;
    const listing = await api.get(listingPath);
    if (changedFields(wantedListing, listing).length > 0) {
      // PUT replaces the whole listing, so it carries over the promo video.
      await api.send("PUT", listingPath, {
        language: PLAY_LISTING.language,
        ...wantedListing,
        ...(listing?.video ? { video: listing.video } : {}),
      });
    }
    if (isSkippingImages) console.log(`Skipping images: no composed files in ${dir}.`);
    for (const { type, files } of images) {
      const current = await imageHashes(api, editId, type);
      if (
        isSameImages(
          current,
          files.map((file) => file.hash),
        )
      )
        continue;
      if (current.length > 0) await api.send("DELETE", `${listingPath}/${type}`);
      for (const file of files) {
        await api.upload(`${listingPath}/${type}`, file.contents, "image/png", file.fileName);
      }
    }
    return api.commit(editId);
  });
  console.log(api.isDryRun ? "\nDry run: nothing was written." : "\nDone. Run check to confirm.");
}

// upload

async function upload(api: Api, options: Options) {
  const aabPath = options.aab ?? "";
  if (!existsSync(aabPath)) throw new Error(`No bundle at ${aabPath}.`);
  const bundle = readFileSync(aabPath);
  await inEdit(api, async (editId) => {
    const tracks = ((await api.get(`/edits/${editId}/tracks`))?.tracks ?? []) as Track[];
    const uploaded = await api.upload(
      `/edits/${editId}/bundles`,
      bundle,
      "application/octet-stream",
      aabPath,
    );
    const versionCode = Number(uploaded?.versionCode);
    if (!Number.isInteger(versionCode)) throw new Error("Google Play returned no versionCode.");
    const problem = versionCodeProblem(versionCode, tracks);
    if (problem) throw new Error(`${problem} Nothing was committed.`);
    console.log(`Uploaded versionCode ${versionCode}.`);
    await api.send("PUT", `/edits/${editId}/tracks/${options.track}`, {
      track: options.track,
      // The PUT replaces the track's releases, so keep the ones with another status, such as the
      // completed release that testers or users have now.
      releases: [
        ...(tracks.find((one) => one.track === options.track)?.releases ?? []).filter(
          (release) => release.status !== options.status,
        ),
        trackRelease(versionCode, options.status, options.notes),
      ],
    });
    return api.commit(editId);
  });
  console.log(`\nDone. The ${options.track} track has a ${options.status} release.`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "help") {
    console.log(USAGE);
    return;
  }
  if (appConfig.android.package !== PACKAGE_NAME) {
    throw new Error(`app.config.js has package ${appConfig.android.package}, not ${PACKAGE_NAME}.`);
  }
  const api = await createApi(options.isDryRun);
  if (options.command === "check") {
    let isSame = false;
    await inEdit(api, async (editId) => {
      isSame = printRows(await checkRows(api, editId, options));
      return false;
    });
    process.exitCode = isSame ? 0 : 1;
  } else if (options.command === "push") await push(api, options);
  else await upload(api, options);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
