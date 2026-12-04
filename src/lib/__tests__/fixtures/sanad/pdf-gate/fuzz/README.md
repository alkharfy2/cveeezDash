Production captures from 2026-12-04: 12 fuzz renders and both structural twins
(invented names and letters, no customer CV text). Each JSON stores the exact
expectation, synthetic master/selection, captured Poppler calls, original codes,
and the failure shapes it covers. The corresponding PDF is unchanged.

Run `npm test -- sanad-cv-pdf-gate-fuzz-replay` for real in-process pdf.js plus
captured Poppler. The capture runner normalizes only binary path/`.exe` and the
temporary PDF argument; it checks every call is used once.

For the entire supplied corpus:

    npx tsx scripts/sanad-evals/replay-pdf-corpus.ts

The two optional arguments override the fuzz and twin JSONL paths. The report is
written to `.tmp/pdf-corpus-replay-report.json`. The corpus declares 400 variants,
but 60 successful variants have no PDF, selection, or Poppler capture. The other
340 variants plus both twins can be replayed. Those 60 omissions are reported,
never counted as replayed passes.

Twin 12 is a real rendering defect, and its old PDF must remain rejected:

* Both engines extract an extra `أ` on pages 1 and 2. pdf.js places these at
  x=427.090/489.246, baseline y=816.750 pt; the page clip ends at y=805.887 pt.
* The Type3 Cairo glyph `g10E` (`ﺄ`) has real outline bounds y=-996.125..0
  in 1000-unit font space. At 10.995 pt its ink spans y=805.798..816.750.
  Thus about 0.089 pt reaches into the preceding sheet, while most of the
  duplicated glyph is clipped. These are the leading visual glyphs of the
  next page's titles, whose full occurrences also appear on the following page.
* The Sanad shell adds 2 pt of top padding to item titles (line-height unchanged, so page
  counts do not grow), which contains the tall Cairo ink. The opted-in Chromium render suite
  re-renders both twins and a second twin-12 variant with additional tall title letters. This fresh-render check requires Chromium; offline replay deliberately
  retains the old PDF's `pdfjs:clipped` and `extra_text` verdicts.

Twin 18 is valid: Arabic-Indic dates, glued letter/number tokens and durations
need bidi reconstruction and an independently verified pdf.js sequence.
