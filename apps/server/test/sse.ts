const READ_TIMEOUT_MS = 5000;

/** Each read includes all earlier chunks, even when two markers arrive together. */
export function openStream(response: Response) {
  if (!response.ok) throw new Error(`The stream returned ${response.status}`);
  if (response.body === null) throw new Error("The stream has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  return {
    async until(marker: string) {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // Cancelling resolves a pending read even if the server never sends another byte.
        void reader.cancel().catch(() => {});
      }, READ_TIMEOUT_MS);
      try {
        while (!text.includes(marker)) {
          const { done, value } = await reader.read();
          if (done)
            throw new Error(`The stream ${timedOut ? "timed out" : "ended"} before ${marker}`);
          text += decoder.decode(value, { stream: true });
        }
        return text;
      } finally {
        clearTimeout(timer);
      }
    },
    async [Symbol.asyncDispose]() {
      try {
        await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    },
  };
}

/** Reads a server-sent event stream as text until `until` appears, then closes it. */
export async function readStream(response: Response, until = "event: ready"): Promise<string> {
  await using stream = openStream(response);
  return await stream.until(until);
}
