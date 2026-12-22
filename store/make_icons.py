"""Draws the app icon set and the Play Store graphics. Run: ../LIMS_BackEnd/.venv/bin/python store/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
NAVY, ORANGE, WHITE, CLEAR = (15, 23, 42, 255), (215, 93, 54, 255), (255, 255, 255, 255), (0, 0, 0, 0)
S = 4  # draw large, then shrink, for smooth edges


def mark(size, frame=ORANGE, flask=WHITE, liquid=ORANGE, scale=0.62):
    """Scan frame around a laboratory flask, centred; `scale` is the share of the canvas it fills."""
    n = size * S
    img = Image.new('RGBA', (n, n), CLEAR)
    d = ImageDraw.Draw(img)
    u = n * scale / 100
    o = (n - 100 * u) / 2
    p = lambda x, y: (o + x * u, o + y * u)

    def line(points, color, w):
        pts = [p(*q) for q in points]
        d.line(pts, fill=color, width=round(w * u), joint='curve')
        for x, y in (pts[0], pts[-1]):
            r = w * u / 2
            d.ellipse((x - r, y - r, x + r, y + r), fill=color)

    for pts in ([(4, 26), (4, 4), (26, 4)], [(74, 4), (96, 4), (96, 26)],
                [(96, 74), (96, 96), (74, 96)], [(26, 96), (4, 96), (4, 74)]):
        line(pts, frame, 8)
    d.polygon([p(*q) for q in [(36.5, 57), (63.5, 57), (71, 72), (69, 76), (31, 76), (29, 72)]], fill=liquid)
    line([(43, 22), (43, 43), (27, 72), (31, 79), (69, 79), (73, 72), (57, 43), (57, 22)], flask, 6)
    line([(38, 21), (62, 21)], flask, 6)
    return img.resize((size, size), Image.LANCZOS)


def on_navy(size, scale):
    img = Image.new('RGBA', (size, size), NAVY)
    img.alpha_composite(mark(size, scale=scale))
    return img


a, s = ROOT / 'assets', ROOT / 'store'
on_navy(1024, .60).convert('RGB').save(a / 'icon.png')
mark(1024, scale=.44).save(a / 'adaptive-foreground.png')  # inside Android's round safe area
mark(1024, WHITE, WHITE, WHITE, .44).save(a / 'adaptive-monochrome.png')
mark(96, WHITE, WHITE, WHITE, .88).save(a / 'notification-icon.png')
mark(1024, scale=.62).save(a / 'splash-icon.png')
on_navy(512, .60).save(s / 'play-icon-512.png')

W, H = 1024, 500
g = Image.new('RGBA', (W * 2, H * 2), NAVY)
g.alpha_composite(mark(560, scale=.9), (130, 220))
d = ImageDraw.Draw(g)
f = lambda z, b: ImageFont.truetype(f"/usr/share/fonts/truetype/dejavu/DejaVuSans{'-Bold' if b else ''}.ttf", z)
d.text((800, 330), 'DC Refractory LIMS', font=f(96, True), fill=WHITE)
d.text((804, 480), 'Scan samples. Confirm receipt.', font=f(52, False), fill=(203, 213, 225, 255))
d.text((804, 556), 'Get lab alerts.', font=f(52, False), fill=(203, 213, 225, 255))
g.resize((W, H), Image.LANCZOS).convert('RGB').save(s / 'feature-graphic-1024x500.png')
