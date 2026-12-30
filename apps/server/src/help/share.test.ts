import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { DEFAULT_HELP_DESIGN } from "../../../../packages/widget/src/help-design.ts";
import { drawShare, SHARE_SIZE, shareOf, shareVersion } from "./share.ts";

const frame = { center: { name: "Acme" }, primary: "#b3261e", logoUpdatedAt: null };
const shareNamed = (title: string, id: string = randomUUID(), font = DEFAULT_HELP_DESIGN.font) => {
  const share = shareOf(frame, { ...DEFAULT_HELP_DESIGN, font }, { id, title });
  if (share === null) throw new Error(`No picture for ${title}`);
  return share;
};
const drawn = async (title: string, id?: string, font?: typeof DEFAULT_HELP_DESIGN.font) => {
  const picture = await drawShare(shareNamed(title, id, font), null);
  if (picture === null) throw new Error("Too many pictures wait");
  return picture;
};
/** How much of a part of the picture is white, as the title is. */
const whiteIn = async (picture: Buffer, area: { top: number; height: number }) => {
  const { data } = await sharp(picture)
    .extract({ left: 0, width: 700, ...area })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data.filter((one) => one > 240).length / data.length;
};

describe("the picture of a page's link", () => {
  test("it has the size that chats and social networks show large", async () => {
    const { format, width, height } = await sharp(await drawn("Refunds")).metadata();
    expect({ format, width, height }).toEqual({ format: "jpeg", ...SHARE_SIZE });
  });

  test("each page has its own shapes, and always the same", async () => {
    const id = randomUUID();
    const first = await drawn("Refunds", id);
    expect((await drawn("Refunds", id)).equals(first)).toBe(true);
    expect((await drawn("Refunds")).equals(first)).toBe(false);
  });

  test("a title of any length stays between the logo and the lower edge", async () => {
    const long = "Connect your own domain and add the 4 DNS records ".repeat(4);
    for (const font of ["sans", "serif", "rounded"] as const) {
      for (const title of ["Refunds", long, "Rechtsschutzversicherungsgesellschaften".repeat(3)]) {
        const picture = await drawn(title, undefined, font);
        expect(await whiteIn(picture, { top: 200, height: 366 }), title).toBeGreaterThan(0.01);
        expect(await whiteIn(picture, { top: 580, height: 50 }), title).toBe(0);
      }
    }
  });

  test("the title is as far from the logo as from the lower edge", async () => {
    const LOGO_END = 168;
    for (const title of ["Refunds", "Add your mailbox to Apple Mail on your iPhone"]) {
      const { data, info } = await sharp(await drawn(title))
        .extract({ left: 0, top: LOGO_END, width: 700, height: SHARE_SIZE.height - LOGO_END })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const rowOf = (at: number) => Math.floor(at / info.width);
      const above = rowOf(data.findIndex((one) => one > 240));
      const below = info.height - 1 - rowOf(data.findLastIndex((one) => one > 240));
      expect(Math.abs(above - below), title).toBeLessThanOrEqual(3);
    }
  });

  test("a title with letters that its fonts lack has none, and an emoji is left out", () => {
    const of = (title: string) => shareOf(frame, DEFAULT_HELP_DESIGN, { id: "en", title });
    expect(of("返金について")).toBeNull();
    expect(of("Возврат денег")).toBeNull();
    expect(of("🎉")).toBeNull();
    expect(of("Settings → Billing 🎉")?.title).toBe("Settings > Billing");
    expect(of("Paramétrer l’abonnement à 10 €")?.title).toBe("Paramétrer l’abonnement à 10 €");
  });

  test("its version changes with what it shows", () => {
    const id = randomUUID();
    expect(shareVersion(shareNamed("Refunds", id))).toBe(shareVersion(shareNamed("Refunds", id)));
    expect(shareVersion(shareNamed("Refund", id))).not.toBe(
      shareVersion(shareNamed("Refunds", id)),
    );
  });

  test("a rush of requests gets an answer at once instead of a long wait", async () => {
    const share = shareNamed("Refunds");
    const all = await Promise.all(Array.from({ length: 12 }, () => drawShare(share, null)));
    expect(all.filter((one) => one === null)).toHaveLength(4);
    expect(await drawShare(share, null)).not.toBeNull();
  });
});
