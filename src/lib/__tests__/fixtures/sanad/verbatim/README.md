All data here is synthetic. No real customer information is included.

- `synthetic-ar-chromium.pdf`: an Arabic CV printed by Chromium.
- `synthetic-ar-chromium.poppler-22.12.txt`: recorded production-container
  `pdftotext -enc UTF-8` stdout (Poppler 22.12.0), including bidi controls and
  the final form feed. Preserve those bytes when editing the fixture.
- `synthetic-ar-chromium.clauses.json`: the 36 clauses extracted by the model;
  each clause appears literally in the PDF.

The regression uses the real PDF through the in-process pdf.js intake and
injects the recorded stdout through `PopplerRunner`; it never launches Poppler.
The RTL date line literally emits `2020 — 2019`, so provenance accepts that
reading as well as the logical RTL `2019 — 2020`. This is not a chronological
validation rule and does not authorize reversing an ordinary LTR date range.

The fixture exercises these readable alternatives of source lines:

- Summary: boundaries around `5` and `Excel`, the glued `وSAP` anchor, neutral
  comma movement, and an adjacent physical wrap.
- Dates: a leading neutral dash beside `01/2021`, and the complete RTL year range.
- Mixed bullet: the glued `وPower` anchor and a sentence period at the other
  edge of the `Power BI` run. Latin tool words retain their order.
- Course and skills: the boundary after `Excel`/`Power BI`, and middle-dot field
  separators. The same separator lets the complete language level verify.
- Activity: the boundary before the embedded year keeps it out of the
  organization's identifier; the role verifies with its actual organization/date
  companions around the literal connector `في`.
- Education: `بكالوريوس` requires the existing adjacent-field companion check
  with `تجارة — شعبة محاسبة` and the institution, followed by record grouping.

The matcher evaluates each engine's complete grouped records independently;
it never constructs a record or wrap by combining the two copies of the CV.
