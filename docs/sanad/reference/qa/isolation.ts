// One application = one fresh browser process + one empty context + one scratch dir.
// Nothing (cookies, localStorage, cache, uploaded CV copies) survives into the next candidate's run.
import { chromium, type Page } from "playwright-core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export async function withIsolatedBrowser<T>(
  allowedHosts: string[],
  run: (page: Page, workDir: string) => Promise<T>,
): Promise<T> {
  const workDir = await mkdtemp(path.join(tmpdir(), "apply-"));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    await context.route("**/*", (route) => {
      const req = route.request();
      const host = new URL(req.url()).hostname;
      const allowed = allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
      // sub-resources (CDNs, CAPTCHA scripts) load; leaving the ATS host is refused
      return !req.isNavigationRequest() || allowed ? route.continue() : route.abort("blockedbyclient");
    });
    return await run(await context.newPage(), workDir);
  } finally {
    await browser.close();
    await rm(workDir, { recursive: true, force: true });
  }
}
