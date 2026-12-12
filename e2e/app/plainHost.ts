import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { listenWith, staticFiles } from "../serve.mjs";

const BUILT = fileURLToPath(new URL("../../app/dist", import.meta.url));

/** The built demo on a host that cannot send the isolation headers, as GitHub Pages: its service worker adds them. */
export async function servePlainly() {
  const server = await listenWith(
    staticFiles({
      root: BUILT,
      index: true,
      headers: { "Cache-Control": "no-cache" },
    }),
    0,
    "localhost",
  );
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
