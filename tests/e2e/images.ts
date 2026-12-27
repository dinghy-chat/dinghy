import type { Locator, Page } from "@playwright/test";

// A 16 × 8 PNG. The image tests check its decoded width.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAAEUlEQVR4nGMIJREwjGqghQYApTd/gWWzk4UAAAAASUVORK5CYII=";

export const pngFile = (name = "screenshot.png") => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(PNG, "base64"),
});

/** Pastes an image into an element, as Ctrl+V does after taking a screenshot. */
export function pasteImage(target: Locator, text = "") {
  return target.evaluate(
    (element, [base64, plain]) => {
      const bytes = Uint8Array.from(atob(base64 ?? ""), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "pasted.png", { type: "image/png" }));
      if (plain) data.setData("text/plain", plain);
      // A plain event, because Firefox ignores clipboardData in the ClipboardEvent constructor.
      const event = new Event("paste", { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      element.dispatchEvent(event);
    },
    [PNG, text],
  );
}

/** Drops an image onto an element, as dragging a file from the desktop does. */
export function dropImage(target: Locator) {
  return target.evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "dropped.png", { type: "image/png" }));
    for (const type of ["dragover", "drop"]) {
      element.dispatchEvent(
        new DragEvent(type, {
          dataTransfer: data,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    }
  }, PNG);
}

/** Expire the first file URL on its way to the server, as in a tab left open. */
export async function expireFirstFileUrl(page: Page, server: { expireUploadUrls(): void }) {
  let requests = 0;
  await page.route("**/v1/files/**", (route) => {
    requests += 1;
    if (requests === 1) server.expireUploadUrls();
    return route.continue();
  });
  return () => requests;
}
