import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { withIsolatedBrowser } from "./isolation.ts";

let server: http.Server;
let port = 0;

before(async () => {
  server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/login") {
      res.setHeader("Set-Cookie", "session=candidate-A; Path=/");
      res.end("<p>logged in as A</p>");
      return;
    }
    res.end(`<p id="c">${req.headers.cookie ?? "no-cookie"}</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

after(() => server.close());

test("candidate B never sees candidate A's session cookie", async () => {
  await withIsolatedBrowser(["127.0.0.1"], async (page) => {
    await page.goto(`http://127.0.0.1:${port}/login`);
    await page.goto(`http://127.0.0.1:${port}/`);
    assert.equal(await page.textContent("#c"), "session=candidate-A"); // sanity: cookie works inside A's run
  });
  const seenByB = await withIsolatedBrowser(["127.0.0.1"], async (page) => {
    await page.goto(`http://127.0.0.1:${port}/`);
    return page.textContent("#c");
  });
  assert.equal(seenByB, "no-cookie");
});

test("navigation outside the allowed ATS host is refused", async () => {
  await assert.rejects(
    withIsolatedBrowser(["127.0.0.1"], (page) => page.goto(`http://localhost:${port}/`)),
    /ERR_BLOCKED_BY_CLIENT/,
  );
});

test("the scratch directory with the CV copy is wiped after the run", async () => {
  let dir = "";
  await withIsolatedBrowser(["127.0.0.1"], async (_page, workDir) => {
    dir = workDir;
    await writeFile(path.join(workDir, "tailored-cv.pdf"), "pdf bytes");
  });
  await assert.rejects(stat(dir));
});
