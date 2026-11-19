import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser } from "playwright-core";
import { execFileSync } from "node:child_process";
import { atsTextCheck } from "./pdf_check.ts";

const OUT = "/tmp/cvqa";
let browser: Browser;

const html = (bullets: number) => `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: "DejaVu Sans", sans-serif; font-size: 11pt; line-height: 1.5; }
</style></head><body>
<h1>أحمد علي – محاسب أول</h1>
<p>البريد: <bdi>ahmed.ali@example.com</bdi> · الهاتف: <bdi dir="ltr">+20 100 000 0001</bdi></p>
<ul>${Array.from({ length: bullets }, (_, i) =>
  `<li>إعداد القوائم المالية الشهرية على SAP وتسوية الحسابات البنكية – بند ${i + 1}</li>`).join("")}</ul>
</body></html>`;

before(async () => {
  execFileSync("mkdir", ["-p", OUT]);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
});
after(() => browser.close());

const must = ["محاسب أول", "ahmed.ali@example.com", "+20 100 000 0001", "SAP"];

test("Chromium-rendered RTL CV passes: one page, logical Arabic, intact e-mail and phone", async () => {
  const page = await browser.newPage();
  await page.setContent(html(8));
  await page.pdf({ path: `${OUT}/good.pdf`, format: "A4", printBackground: true });
  const r = atsTextCheck(`${OUT}/good.pdf`, must);
  assert.deepEqual(r, { ok: true, pages: 1, shapedGlyphs: false, missing: [] });
});

test("tailoring that overflows to a second page is caught", async () => {
  const page = await browser.newPage();
  await page.setContent(html(60));
  await page.pdf({ path: `${OUT}/long.pdf`, format: "A4" });
  const r = atsTextCheck(`${OUT}/long.pdf`, must);
  assert.equal(r.ok, false);
  assert.ok(r.pages > 1);
});

test("a pre-shaped (reshaper + bidi) PDF is rejected as unreadable for ATS", () => {
  execFileSync("python3", ["-I", "/home/claude/qa/make_bad_pdf.py", `${OUT}/bad.pdf`]);
  const r = atsTextCheck(`${OUT}/bad.pdf`, must);
  assert.equal(r.ok, false);
  assert.equal(r.shapedGlyphs, true);
});
