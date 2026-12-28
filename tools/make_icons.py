from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

grad = Image.new("RGB", (S, S))
d = ImageDraw.Draw(grad)
c1 = (124, 58, 237)   # violet
c2 = (236, 72, 153)   # pink
for y in range(S):
    t = y / (S - 1)
    d.line([(0, y), (S, y)], fill=(
        int(c1[0] + (c2[0] - c1[0]) * t),
        int(c1[1] + (c2[1] - c1[1]) * t),
        int(c1[2] + (c2[2] - c1[2]) * t),
    ))

mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.225), fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)
# waveform bars
bars = [0.30, 0.52, 0.78, 0.46, 0.66, 0.34]
width = S * 0.062
gap = S * 0.035
total = len(bars) * width + (len(bars) - 1) * gap
x = (S - total) / 2
cy = S / 2
for h in bars:
    top = cy - (S * 0.34) * h
    bottom = cy + (S * 0.34) * h
    d.rounded_rectangle([x, top, x + width, bottom], radius=width / 2, fill=(255, 255, 255, 245))
    x += width + gap

img.save("/tmp/wavetune_icon_master.png")

BASE = "/workspace/wavetune/app/src/main/res/"
import os
def save(image, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.save(path)
    print("wrote", path)

for folder, size in [("mipmap-mdpi", 48), ("mipmap-hdpi", 72), ("mipmap-xhdpi", 96),
                     ("mipmap-xxhdpi", 144), ("mipmap-xxxhdpi", 192)]:
    save(img.resize((size, size), Image.LANCZOS), BASE + folder + "/ic_launcher.png")
    save(img.resize((size, size), Image.LANCZOS), BASE + folder + "/ic_launcher_round.png")

# adaptive foreground: bars only, inset for the safe zone
fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
fd = ImageDraw.Draw(fg)
bars = [0.30, 0.52, 0.78, 0.46, 0.66, 0.34]
width = S * 0.062
gap = S * 0.035
total = len(bars) * width + (len(bars) - 1) * gap
x = (S - total) / 2
cy = S / 2
for h in bars:
    top = cy - (S * 0.26) * h
    bottom = cy + (S * 0.26) * h
    fd.rounded_rectangle([x, top, x + width, bottom], radius=width / 2, fill=(255, 255, 255, 255))
    x += width + gap

for folder, size in [("mipmap-mdpi", 108), ("mipmap-hdpi", 162), ("mipmap-xhdpi", 216),
                     ("mipmap-xxhdpi", 324), ("mipmap-xxxhdpi", 432)]:
    save(fg.resize((size, size), Image.LANCZOS), BASE + folder + "/ic_launcher_foreground.png")
