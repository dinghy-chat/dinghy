import { once } from "node:events";
import { createServer, type Socket } from "node:net";

/**
 * A server that takes each connection and never answers, for a mail server or a file store that
 * hangs. `closed` counts the connections whose client gave up.
 */
export async function hungServer() {
  const sockets = new Set<Socket>();
  const counts = { opened: 0, closed: 0 };
  const server = createServer((socket) => {
    counts.opened++;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => counts.closed++);
    // Without a reader, the socket never learns that its client left.
    socket.resume();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    address: `127.0.0.1:${port}`,
    counts,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
