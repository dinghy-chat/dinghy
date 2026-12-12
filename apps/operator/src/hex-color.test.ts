import { describe, expect, test } from "vitest";
import { hexColor, shadeHex, shadeOf } from "./hex-color.ts";

describe("a typed or pasted color", () => {
  test.each([
    ["#7b2723", "#7b2723"],
    ["#7B2723", "#7b2723"],
    ["7b2723", "#7b2723"],
    [" #7b2723 \n", "#7b2723"],
    ["#7b2723;", "#7b2723"],
  ])("reads %j as %s", (text, color) => {
    expect(hexColor(text)).toBe(color);
  });

  test.each(["", "#7b272", "#7b27231", "#7g2723", "red"])("refuses %j", (text) => {
    expect(hexColor(text)).toBeNull();
  });
});

describe("the widget color picker", () => {
  test.each(["#000000", "#ffffff", "#808080", "#0b2239", "#e5352b", "#2fd582", "#df2778"])(
    "keeps the original %s on opening",
    (hex) => {
      expect(shadeHex(shadeOf(hex))).toBe(hex);
    },
  );
  test("the top of the plane runs from white to the hue and the bottom is black", () => {
    const shade = { hue: 120, saturation: 1, brightness: 1 };
    expect(shadeHex(shade)).toBe("#00ff00");
    expect(shadeHex({ ...shade, saturation: 0 })).toBe("#ffffff");
    expect(shadeHex({ ...shade, brightness: 0 })).toBe("#000000");
    expect(shadeHex({ ...shade, hue: 360 })).toBe("#ff0000");
  });
});
