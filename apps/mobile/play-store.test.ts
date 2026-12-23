import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  isSameImages,
  PLAY_SCOPE,
  parseArgs,
  parseServiceAccount,
  playJwtClaims,
  sha256,
  signAssertion,
  trackRelease,
  versionCodeProblem,
} from "./scripts/play-store-logic.ts";
import { LISTING, PLAY_LISTING, PLAY_SLIDES, SLIDES } from "./store/listing.ts";

function serviceAccountJson(privateKey: string) {
  return JSON.stringify({
    type: "service_account",
    client_email: "uploads@dinghy.iam.gserviceaccount.com",
    private_key: privateKey,
    private_key_id: "KEY",
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

describe("the service account token", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const account = parseServiceAccount(serviceAccountJson(pem));

  test("asks for the androidpublisher scope for one hour", () => {
    expect(playJwtClaims(account, 1_000)).toEqual({
      iss: "uploads@dinghy.iam.gserviceaccount.com",
      scope: PLAY_SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_000,
      exp: 4_600,
    });
  });

  test("carries an RS256 signature that the public key verifies", () => {
    const [header = "", claims = "", signature = ""] = signAssertion(account, 5_000).split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "RS256",
      kid: "KEY",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString()).iat).toBe(5);
    const isValid = verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
    expect(isValid).toBe(true);
  });

  test("refuses a key that is not a complete service account key", () => {
    expect(() => parseServiceAccount(JSON.stringify({ type: "authorized_user" }))).toThrow(
      "not a service account",
    );
    expect(() =>
      parseServiceAccount(JSON.stringify({ type: "service_account", client_email: "a" })),
    ).toThrow("no private_key");
  });
});

test("the Play listing fits Google's limits", () => {
  expect(PLAY_LISTING.title.length).toBeLessThanOrEqual(30);
  expect(PLAY_LISTING.shortDescription.length).toBeLessThanOrEqual(80);
  expect(PLAY_LISTING.fullDescription.length).toBeLessThanOrEqual(4000);
  expect(LISTING.whatsNew.length).toBeLessThanOrEqual(500);
});

test("the Play slides name no brand of phone and keep the App Store slides as they are", () => {
  expect(PLAY_SLIDES.map((slide) => slide.accent).join(" ")).not.toMatch(/iPhone/);
  expect(PLAY_SLIDES.map((slide) => slide.name)).toEqual(SLIDES.map((slide) => slide.name));
  expect(SLIDES[0].accent).toBe("on your iPhone");
  expect(LISTING.name).toBe(PLAY_LISTING.title);
});

test("sha256 matches the hash Google Play returns for an image", () => {
  expect(sha256(Buffer.from("dinghy"))).toMatch(/^[0-9a-f]{64}$/);
});

test("isSameImages needs the same images in the same order", () => {
  expect(isSameImages(["a", "b"], ["a", "b"])).toBe(true);
  expect(isSameImages(["b", "a"], ["a", "b"])).toBe(false);
  expect(isSameImages(["a"], ["a", "b"])).toBe(false);
  expect(isSameImages([undefined], ["a"])).toBe(false);
  expect(isSameImages([], [])).toBe(true);
});

describe("versionCodeProblem", () => {
  const tracks = [
    { track: "internal", releases: [{ versionCodes: ["3"], status: "draft" }] },
    { track: "production", releases: [{ versionCodes: ["1", "2"] }] },
    { track: "beta" },
  ];

  test("accepts a version code above every track", () => {
    expect(versionCodeProblem(4, tracks)).toBeNull();
    expect(versionCodeProblem(1, [])).toBeNull();
  });

  test("names the track that already has a version code as high", () => {
    expect(versionCodeProblem(3, tracks)).toBe(
      "The bundle has versionCode 3, but the internal track already has 3. The version code is the commit count, so build a newer commit of main.",
    );
  });
});

test("trackRelease writes notes only when there are some", () => {
  expect(trackRelease(5, "draft", null)).toEqual({ versionCodes: ["5"], status: "draft" });
  expect(trackRelease(5, "completed", "Fixes")).toEqual({
    versionCodes: ["5"],
    status: "completed",
    releaseNotes: [{ language: "en-US", text: "Fixes" }],
  });
});

describe("parseArgs", () => {
  test("reads the upload options with their defaults", () => {
    expect(parseArgs(["upload", "--aab", "app.aab"])).toEqual({
      command: "upload",
      screenshots: null,
      isDryRun: false,
      aab: "app.aab",
      track: "internal",
      notes: null,
      status: "draft",
    });
    expect(
      parseArgs([
        "upload",
        "--aab",
        "app.aab",
        "--track",
        "production",
        "--notes",
        "First release",
        "--status",
        "completed",
      ]),
    ).toMatchObject({ track: "production", notes: "First release", status: "completed" });
  });

  test("reads the push options", () => {
    expect(parseArgs(["push", "--dry-run", "--screenshots", "out"])).toMatchObject({
      command: "push",
      isDryRun: true,
      screenshots: "out",
    });
  });

  test("refuses unknown input and options the command does not take", () => {
    expect(parseArgs([]).command).toBe("help");
    expect(() => parseArgs(["submit"])).toThrow("Unknown command");
    expect(() => parseArgs(["upload"])).toThrow("upload needs --aab");
    expect(() => parseArgs(["upload", "--aab", "--track", "x"])).toThrow("--aab needs a value");
    expect(() => parseArgs(["upload", "--aab", "a", "--status", "live"])).toThrow(
      "--status takes draft or completed",
    );
    expect(() => parseArgs(["check", "--dry-run"])).toThrow("check does not take --dry-run");
    expect(() => parseArgs(["upload", "--aab", "a", "--dry-run"])).toThrow(
      "upload does not take --dry-run",
    );
  });
});
