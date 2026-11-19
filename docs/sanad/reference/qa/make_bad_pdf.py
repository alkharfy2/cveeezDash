"""Reproduce the classic Python Arabic-PDF hack (arabic_reshaper + python-bidi + reportlab).

It looks right on screen but stores shaped glyphs in visual order, so ATS parsers read garbage.
"""
import sys

import arabic_reshaper
from bidi.algorithm import get_display
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

pdfmetrics.registerFont(TTFont("DejaVu", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"))
c = canvas.Canvas(sys.argv[1], pagesize=A4)
c.setFont("DejaVu", 14)
for i, line in enumerate(["أحمد علي – محاسب أول", "البريد: ahmed.ali@example.com", "خبرة على SAP"]):
    c.drawRightString(550, 800 - i * 24, get_display(arabic_reshaper.reshape(line)))
c.save()
