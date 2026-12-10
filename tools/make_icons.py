"""Generate app icons for desktop (png/ico/tray), web remote and Android (adaptive foreground)."""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def gradient(size, c1, c2):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = lerp(c1, c2, t)
    return img

def pads(draw, x0, y0, span, alpha_img=None, lit=(1, 1)):
    n = 3
    gap = span * 0.08
    cell = (span - gap * (n - 1)) / n
    r = cell * 0.24
    for row in range(n):
        for col in range(n):
            x = x0 + col * (cell + gap)
            y = y0 + row * (cell + gap)
            on = (col, row) == lit or (col, row) in [(0, 2), (2, 0)]
            fill = (255, 255, 255, 255) if on else (255, 255, 255, 90)
            draw.rounded_rectangle([x, y, x + cell, y + cell], radius=r, fill=fill)

def full_icon(size):
    s = size * 4
    bg = gradient(s, (99, 102, 241), (34, 211, 238)).convert("RGBA")
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
    out = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)
    layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    pads(ImageDraw.Draw(layer), s * 0.2, s * 0.2, s * 0.6)
    out = Image.alpha_composite(out, layer)
    return out.resize((size, size), Image.LANCZOS)

def foreground(size):
    # Adaptive icon foreground: content inside the 66% safe zone.
    s = size * 4
    layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    span = s * 0.40
    pads(ImageDraw.Draw(layer), (s - span) / 2, (s - span) / 2, span)
    return layer.resize((size, size), Image.LANCZOS)

def main():
    assets = os.path.join(ROOT, "desktop", "assets")
    os.makedirs(assets, exist_ok=True)
    big = full_icon(512)
    big.save(os.path.join(assets, "icon.png"))
    big.save(os.path.join(ROOT, "desktop", "src", "web", "icon.png"))
    full_icon(256).save(os.path.join(assets, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    full_icon(32).save(os.path.join(assets, "tray.png"))
    full_icon(256).save(os.path.join(ROOT, "docs", "icon.png")) if os.path.isdir(os.path.join(ROOT, "docs")) else None

    res = os.path.join(ROOT, "android", "app", "src", "main", "res")
    for name, px in {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}.items():
        d = os.path.join(res, f"mipmap-{name}")
        os.makedirs(d, exist_ok=True)
        foreground(px).save(os.path.join(d, "ic_launcher_foreground.png"))
    print("icons ok")

if __name__ == "__main__":
    main()
