// Gate every tailored CV before upload: page count, and whether an ATS can read the text back.
// Pre-shaped Arabic glyphs (Unicode presentation forms) mean the PDF stores how the text LOOKS,
// not what it SAYS: parsers then extract reversed, unsearchable Arabic.
import { execFileSync } from "node:child_process";

const PRESENTATION_FORMS = /[ﭐ-﷿ﹰ-ﻼ]/;

export interface AtsCheck {
  ok: boolean;
  pages: number;
  shapedGlyphs: boolean;
  missing: string[];
}

export function atsTextCheck(pdfPath: string, mustContain: string[], maxPages = 1): AtsCheck {
  const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? Number.NaN);
  const text = execFileSync("pdftotext", ["-enc", "UTF-8", pdfPath, "-"], { encoding: "utf8" });
  const shapedGlyphs = PRESENTATION_FORMS.test(text);
  const missing = mustContain.filter((t) => !text.includes(t));
  return { ok: pages <= maxPages && !shapedGlyphs && missing.length === 0, pages, shapedGlyphs, missing };
}
