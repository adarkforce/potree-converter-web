import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Served = {
  readonly bytes?: Buffer;
  readonly modified?: string;
  readonly status?: number;
  /** Where the browser is sent on to. */
  readonly location?: string;
  /** No other site may read it. */
  readonly closed?: boolean;
  /** Without saying how long it is. */
  readonly unmeasured?: boolean;
  /** Never answers. */
  readonly silent?: boolean;
  /** Sends only this much, and then waits or hangs up. */
  readonly stop?: { readonly after: number; readonly then: "wait" | "hang up" };
};

/** A site with files, which a test can change. Counts the answers that nobody waited for. */
export async function serveFiles(files: Record<string, Served>) {
  const counts = { abandoned: 0 };
  const server = createServer((request, response) => {
    const file = files[new URL(request.url!, "http://localhost").pathname] ?? {
      status: 404,
    };
    response.on("close", () => {
      if (!response.writableFinished) counts.abandoned++;
    });
    if (!file.silent) send(response, file);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    files,
    counts,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function send(
  response: ServerResponse,
  {
    bytes = Buffer.alloc(0),
    modified,
    status = 200,
    location,
    closed,
    unmeasured,
    stop,
  }: Served,
): void {
  response.writeHead(location ? 302 : status, {
    ...(!closed && { "Access-Control-Allow-Origin": "*" }),
    ...(modified && { "Last-Modified": modified }),
    ...(location && { Location: location }),
    ...(!unmeasured && { "Content-Length": bytes.length }),
  });
  if (!stop) return void response.end(bytes);
  response.write(bytes.subarray(0, stop.after), () => {
    if (stop.then === "hang up") setTimeout(() => response.destroy(), 200);
  });
}
