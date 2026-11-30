import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Express, Router } from "express";

export interface Running {
  /** http://127.0.0.1:<port> (plus the mount path, if any) */
  base: string;
  server: Server;
  app: Express;
  close(): Promise<void>;
}

/**
 * Serves a generated router over real HTTP on an ephemeral port. `setup` may also attach
 * WebSocket upgrade handlers to the underlying http.Server.
 */
export async function serve(router: Router, setup?: (server: Server) => void, mount = ""): Promise<Running> {
  const app = express();
  app.use(mount || "/", router);
  const server = createServer(app);
  setup?.(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}${mount}`,
    server,
    app,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
