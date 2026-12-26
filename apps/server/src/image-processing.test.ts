import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { jpeg, noise, png, webp } from "../test/images.ts";
import { imageFormat, MAX_BYTES, processImage, smallCopy } from "./uploads.ts";

describe("processing an image", () => {
  test.each([
    ["PNG", png, "image/png"],
    ["JPEG", jpeg, "image/jpeg"],
    ["WebP", webp, "image/webp"],
  ])("a %s keeps its format", async (_name, make, type) => {
    const result = await processImage(await make());
    expect(result).toMatchObject({ contentType: type, width: 40, height: 20 });
  });

  test("the format comes from the bytes, not a name", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
    );
    expect(await processImage(svg)).toBe("not_an_image");
  });

  test.each([
    ["GIF", () => noise(10, 10).gif().toBuffer()],
    ["TIFF", () => noise(10, 10).tiff().toBuffer()],
    ["AVIF", () => noise(10, 10).avif().toBuffer()],
    ["plain text", async () => Buffer.from("hello, this is not an image")],
    ["an empty body", async () => Buffer.alloc(0)],
  ])("%s is refused", async (_name, make) => {
    expect(await processImage(await make())).toBe("not_an_image");
  });

  test.each([
    ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["GIF", Buffer.from("GIF89a")],
    ["TIFF", Buffer.from([0x49, 0x49, 0x2a, 0x00])],
    ["PDF", Buffer.from("%PDF-1.7")],
    ["HEIF", Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])],
    ["a RIFF that is not WebP", Buffer.from("RIFF\0\0\0\0WAVEfmt ")],
  ])("%s never reaches the decoder", (_name, bytes) => {
    expect(imageFormat(bytes)).toBeNull();
  });

  test.each([
    ["png", png],
    ["jpeg", jpeg],
    ["webp", webp],
  ])("the first bytes of a %s name its format", async (format, make) => {
    expect(imageFormat(await make())).toBe(format);
  });

  test("a truncated image is refused", async () => {
    const whole = await png(200, 200);
    expect(await processImage(whole.subarray(0, whole.length / 3))).toBe("not_an_image");
  });

  test("an image over 16 megapixels is refused before it decodes", async () => {
    // Highly compressible, so it is small on disk and huge when decoded.
    const bomb = await sharp({
      create: { width: 5000, height: 4000, channels: 3, background: "#000" },
    })
      .png()
      .toBuffer();
    expect(bomb.length).toBeLessThan(MAX_BYTES);
    expect(await processImage(bomb)).toBe("too_many_pixels");
  });

  test("a photo with EXIF orientation 6 stays upright, and its EXIF data is gone", async () => {
    // Stored sideways: 40 wide and 20 tall, with a tag that says to turn it.
    const sideways = await noise(40, 20)
      .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: "secret-location" } } })
      .jpeg()
      .toBuffer();
    const result = await processImage(sideways);
    if (typeof result === "string") throw new Error(result);
    expect(result).toMatchObject({ width: 20, height: 40 });
    const metadata = await sharp(result.data).metadata();
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.exif).toBeUndefined();
    expect(Buffer.from(result.data).includes("secret-location")).toBe(false);
  });

  test("a large image shrinks to 2560 pixels on its longest side, and keeps its shape", async () => {
    const result = await processImage(await noise(4000, 3000).jpeg().toBuffer());
    expect(result).toMatchObject({ contentType: "image/jpeg", width: 2560, height: 1920 });
  });

  test("a sideways photo shrinks along its upright longest side", async () => {
    const sideways = await noise(4000, 2000).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect(await processImage(sideways)).toMatchObject({ width: 1280, height: 2560 });
  });

  test("bytes appended after an image do not survive", async () => {
    const payload = Buffer.concat([await png(), Buffer.from("<script>alert(1)</script>")]);
    const result = await processImage(payload);
    if (typeof result === "string") throw new Error(result);
    expect(Buffer.from(result.data).includes("<script>")).toBe(false);
  });
});

describe("the small copy a chat draws", () => {
  const sizeOf = async (image: Buffer) => {
    const small = await smallCopy(image);
    if (small === null) return null;
    const { format, width, height, hasAlpha } = await sharp(small).metadata();
    return { format, width, height, hasAlpha };
  };

  test("a picture is at most 900 pixels wide, however tall it is", async () => {
    const wide = await noise(2560, 1920).jpeg().toBuffer();
    expect(await sizeOf(wide)).toMatchObject({ format: "webp", width: 900, height: 675 });
    const portrait = await noise(1920, 2560).jpeg().toBuffer();
    expect(await sizeOf(portrait)).toMatchObject({ width: 900, height: 1200 });
  });

  test("a narrow, very tall screenshot is never enlarged, and keeps its clear background", async () => {
    const tall = await noise(300, 2560).blur(2).ensureAlpha(0.5).png().toBuffer();
    expect(await sizeOf(tall)).toEqual({
      format: "webp",
      width: 300,
      height: 2560,
      hasAlpha: true,
    });
  });

  test("a picture has none when the copy would save less than half, or cannot be made", async () => {
    const icon = await sharp({
      create: { width: 32, height: 32, channels: 4, background: "#336699" },
    })
      .png()
      .toBuffer();
    expect(await smallCopy(icon)).toBeNull();
    expect(await smallCopy(await webp(600, 400))).toBeNull();
    expect(await smallCopy(Buffer.from("not an image"))).toBeNull();
  });
});
