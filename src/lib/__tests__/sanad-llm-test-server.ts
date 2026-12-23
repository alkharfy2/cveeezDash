import './sanad-test-guard';
import http from 'node:http';

export interface CapturedRequest {
  method: string | undefined;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

type Reply = { body: unknown; status?: number } | null;

/** Closing all connections also releases deliberately stalled timeout fixtures. */
export async function withLoopback(
  run: (fixture: { baseUrl: string; requests: CapturedRequest[]; respond: (body: unknown, status?: number) => void; stall: () => void;
    /** Answer by request; null stalls that request only. */
    handle: (reply: (request: CapturedRequest) => Reply | Promise<Reply>) => void }) => Promise<void>,
): Promise<void> {
  const requests: CapturedRequest[] = [];
  let reply: (request: CapturedRequest) => Reply | Promise<Reply> = () => ({ body: {} });
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = { method: req.method, url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
    requests.push(request);
    const response = await reply(request);
    if (response) {
      res.writeHead(response.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response.body));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  try {
    await run({
      baseUrl: `http://127.0.0.1:${address.port}`, requests,
      respond: (body, status = 200) => { reply = () => ({ body, status }); },
      stall: () => { reply = () => null; },
      handle: (fn) => { reply = fn; },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  }
}
