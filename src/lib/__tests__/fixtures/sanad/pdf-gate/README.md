Synthetic master CV PDFs captured with local Chrome 158 and Poppler 26.09 on
2026-12-03. Production Chrome 156 / Poppler 22.12 exhibited the same regressions.
No customer data. Each expectation is the exact input given to `checkCvPdf`.
The Poppler calls preserve stdout/stderr and arguments, replacing only the PDF
path with `<pdf>`. The captured test loads the PDFs with the gate's real pdf.js
engine in-process and replays Poppler by command and arguments; no browser or
Poppler installation is needed.
