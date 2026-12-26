#!/usr/bin/env python3
# Every app-icon raster and generated file for MOSS and MOSS Code, from the SVG masters:
#   python3 scripts/make-app-icons.py            (repo root, macOS: qlmanage renders, iconutil packs .icns)
# Masters: assets/brand/moss/app-icon*.svg (MOSS's gold ball; light eyes white, dark eyes ink, per the owner's
# pick) and assets/brand/moss-code/app-icon/*.svg (the gold gem). Small sizes (<=32px) use the small masters:
# bigger eyes / wider seams, drawn at those sizes only. macOS tiles sit on Apple's grid (824 of 1024, rx186),
# as each app's icon did before; Windows/Linux MOSS Code keeps its rounded-tile shape, MOSS its inset tile.
# After this, run `scripts/pinned-bun scripts/brand-icons.ts` so outputs.json records the new hashes.
import io
import json
import pathlib
import shutil
import struct
import subprocess
import tempfile

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
MOSS = ROOT / "assets/brand/moss"
CODE = ROOT / "assets/brand/moss-code/app-icon"
SIZES = [16, 24, 32, 48, 64, 128, 256, 512]
MARK_SHARE = 0.72  # Width within the visible tile, before any platform padding.


def body(svg: pathlib.Path) -> str:
    t = svg.read_text()
    return t[t.index(">") + 1 : t.rindex("</svg>")].strip()


def apply_mask(im: Image.Image, kind):
    if kind is None: return im
    m = Image.new("L", im.size, 0)
    d = ImageDraw.Draw(m)
    if kind == "inset": d.rounded_rectangle([100, 100, 923, 923], radius=186, fill=255)
    else: d.rounded_rectangle([0, 0, 1023, 1023], radius=230, fill=255)
    im = im.copy(); im.putalpha(m); return im


def render(svg_text: str, size: int, tmp: pathlib.Path, name: str, mask=None) -> Image.Image:
    src = tmp / f"{name}.svg"
    src.write_text(svg_text)
    subprocess.run(["qlmanage", "-t", "-s", "1024", "-o", str(tmp), str(src)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    im = apply_mask(Image.open(tmp / f"{name}.svg.png").convert("RGBA"), mask)
    return im if im.size == (size, size) else im.resize((size, size), Image.LANCZOS)


def svg1024(inner: str) -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">{inner}</svg>'


def mac_grid(body100: str) -> str:
    return svg1024(
        '<defs><clipPath id="t"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath></defs>'
        f'<g clip-path="url(#t)"><svg x="100" y="100" width="824" height="824" viewBox="0 0 100 100">{body100}</svg></g>'
    )


def mac_grid_gem(body1024: str) -> str:
    return svg1024(
        '<defs><clipPath id="t"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath></defs>'
        f'<g clip-path="url(#t)"><g transform="translate(100 100) scale(0.8046875)">{body1024}</g></g>'
    )


def rounded100(body100: str, tile: str) -> str:
    return svg1024(
        '<defs><clipPath id="t"><rect x="0" y="0" width="1024" height="1024" rx="230"/></clipPath></defs>'
        f'<rect x="0" y="0" width="1024" height="1024" rx="230" fill="{tile}"/>'
        f'<g clip-path="url(#t)"><svg x="0" y="0" width="1024" height="1024" viewBox="0 0 100 100">{body100}</svg></g>'
    )


def small_gem(body1024: str) -> str:
    out = body1024.replace('stroke-width="6"', 'stroke-width="10"')
    assert out != body1024
    return out


def write_pngs(svg_for_size, outdir: pathlib.Path, tmp: pathlib.Path, sizes=SIZES, mask=None):
    outdir.mkdir(parents=True, exist_ok=True)
    cache = {}
    for n in sizes:
        src = svg_for_size(n)
        if src not in cache:
            cache[src] = render(src, 1024, tmp, f"src{len(cache)}", mask)
        cache[src].resize((n, n), Image.LANCZOS).save(outdir / f"{n}x{n}.png")


def write_ico(pngs: dict[int, bytes], path: pathlib.Path):
    head = struct.pack("<HHH", 0, 1, len(pngs))
    entries, blob, at = b"", b"", 6 + 16 * len(pngs)
    for n in sorted(pngs):
        b = pngs[n]
        entries += struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(b), at)
        blob += b
        at += len(b)
    path.write_bytes(head + entries + blob)


def write_icns(images: dict[int, Image.Image], path: pathlib.Path, tmp: pathlib.Path):
    iconset = tmp / "icon.iconset"
    iconset.mkdir(exist_ok=True)
    names = [(32, "icon_16x16@2x.png"), (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"), (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"), (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"), (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png")]
    for px, name in names:
        images[px].save(iconset / name)
    subprocess.run(["iconutil", "-c", "icns", "-o", str(path), str(iconset)], check=True)


def ico_pngs(svg_for_size, tmp, sizes=(16, 24, 32, 48, 64, 128, 256), mask=None):
    out, cache = {}, {}
    for n in sizes:
        src = svg_for_size(n)
        if src not in cache:
            cache[src] = render(src, 1024, tmp, f"ico{len(cache)}", mask)
        buf = io.BytesIO()
        cache[src].resize((n, n), Image.LANCZOS).save(buf, format="PNG")
        out[n] = buf.getvalue()
    return out


def icns_images(svg_for_size, tmp, mask=None):
    out, cache = {}, {}
    for n in (32, 64, 128, 256, 512, 1024):
        src = svg_for_size(n)
        if src not in cache:
            cache[src] = render(src, 1024, tmp, f"icns{len(cache)}", mask)
        out[n] = cache[src].resize((n, n), Image.LANCZOS)
    return out


def ios_set(outdir: pathlib.Path, light: str, dark: str, tmp: pathlib.Path, stems=("icon-light", "icon-dark", "icon-tinted")):
    outdir.mkdir(parents=True, exist_ok=True)
    for old in outdir.glob("*.png"):
        old.unlink()
    render(light, 1024, tmp, "ios-light").convert("RGB").save(outdir / f"{stems[0]}.png")
    dark_im = render(dark, 1024, tmp, "ios-dark")
    dark_im.convert("RGB").save(outdir / f"{stems[1]}.png")
    dark_im.convert("L").convert("RGB").save(outdir / f"{stems[2]}.png")
    entries = [
        {"filename": f"{stems[0]}.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
        {"appearances": [{"key": "luminosity", "value": "dark"}], "filename": f"{stems[1]}.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
        {"appearances": [{"key": "luminosity", "value": "tinted"}], "filename": f"{stems[2]}.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
    ]
    (outdir / "Contents.json").write_text(json.dumps({"images": entries, "info": {"author": "xcode", "version": 1}}, indent=2) + "\n")


# MOSS's icon family (part 2): one gold ball in six expressions. Number 1 is the installed icon above;
# number 2 is the owner's wink drawing. Eyes are the paper white in light, ink in dark; cuts are the tile colour.
K_GRAD = ("57%", "38%", "61%", 58, "#DF8210", "#F6A217", "#FFCF55")
N_GRAD = ("20%", "17%", "90%", 68, "#FFCC55", "#FFAC18", "#EF8714")
SHADE = '<path d="M9 78 L96 30 A50 50 0 0 1 9 78" fill="#BD5600" opacity="0.26"/>'
DESIGNS = [
    dict(grad=K_GRAD, scale=0.84, shade=SHADE, cuts=[("M-3 85 L103 26", 7)], centre=(44, 34), rot=-6,
         eyes=[(-15.5, -10.0, 10, 20, 5.0), (6.0, -9.0, 9.0, 18.0, 4.5)]),
    dict(grad=N_GRAD, scale=0.86, shade="", cuts=[("M1 89L41 58L104 74M41 58L18 4", 6)], centre=(62, 39), rot=8,
         eyes=[(-17.0, -10.5, 11, 21, 5.5), (4.075, -3.74, 14.85, 7.48, 3.74)]),
    dict(grad=K_GRAD, scale=0.85, shade=SHADE, cuts=[("M-3 30 L103 78", 6.5)], centre=(56, 35), rot=-3,
         eyes=[(-13, -9, 8, 18, 4.0), (5, -9, 8, 18, 4.0)]),
    dict(grad=K_GRAD, scale=0.85, shade=SHADE, cuts=[("M-3 72 L103 58", 7)], centre=(47, 28), rot=0,
         eyes=[(-15.5, -7.5, 13, 15, 7.5), (6, -7.5, 13, 15, 7.5)]),
    dict(grad=K_GRAD, scale=0.85, shade=SHADE, cuts=[("M0 98 L46 68 L102 90 M46 68 L58 102", 6)], centre=(48, 42), rot=2,
         eyes=[(-19, -3.5, 16, 7, 3.5), (5, -3.5, 16, 7, 3.5)]),
    dict(grad=K_GRAD, scale=0.85, shade=SHADE, cuts=[("M-3 80 L103 40", 6.5)], centre=(47, 34), rot=0,
         eyes=[(-19, -6, 12, 12, 6.0), (9, -6, 12, 12, 6.0)]),
]


def moss_svg(design, dark=False, small=False):
    tile = "#211E1D" if dark else "#FFFAF2"
    eye = "#251B11" if dark else "#FFFAF2"
    cx, cy, r, stop, c0, c1, c2 = design["grad"]
    # Eyes were drawn in tile coordinates, outside the ball's own transform.
    # Fit the whole drawing together to preserve each expression and the small cut.
    scale = design["scale"] + 0.05 if small else design["scale"]
    fit = MARK_SHARE / scale
    cuts = "".join(
        f'<path d="{d}" fill="none" stroke="{tile}" stroke-width="{10 if small else w}"/>'
        for d, w in design["cuts"]
    )
    rects = ""
    for x, y, w, h, rx in design["eyes"]:
        if small:
            x, y, w, h, rx = x * 1.2, y * 1.2, w * 1.35, h * 1.35, rx * 1.35
        rects += f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="{rx:g}"/>'
    ex, ey = design["centre"]
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100">\n'
        f'<defs><radialGradient id="ball" cx="{cx}" cy="{cy}" r="{r}"><stop stop-color="{c0}"/><stop offset="{stop}%" stop-color="{c1}"/><stop offset="100%" stop-color="{c2}"/></radialGradient></defs>\n'
        f'<rect width="100" height="100" fill="{tile}"/>\n'
        f'<g transform="translate(50 50) scale({fit:.9g}) translate(-50 -50)">'
        f'<g transform="translate(50 50) scale({scale}) translate(-50 -50)"><circle cx="50" cy="50" r="50" fill="url(#ball)"/>{design["shade"]}{cuts}</g>'
        f'<g transform="translate({ex} {ey}) rotate({design["rot"]})" fill="{eye}">{rects}</g></g></svg>\n'
    )


def moss_body(design, dark=False, small=False):
    return body_text(moss_svg(design, dark, small))


def body_text(t: str) -> str:
    return t[t.index(">") + 1 : t.rindex("</svg>")].strip()


def main():
    # The masters themselves are regenerated from the family designs, so they cannot drift from the code.
    (MOSS / "app-icon.svg").write_text(moss_svg(DESIGNS[0]))
    (MOSS / "app-icon-dark.svg").write_text(moss_svg(DESIGNS[0], dark=True))
    (MOSS / "app-icon-small.svg").write_text(moss_svg(DESIGNS[0], small=True))
    (MOSS / "family").mkdir(parents=True, exist_ok=True)
    for i, d in enumerate(DESIGNS, 1):
        (MOSS / "family" / f"icon-{i}.svg").write_text(moss_svg(d))
        (MOSS / "family" / f"icon-{i}-dark.svg").write_text(moss_svg(d, dark=True))
        (MOSS / "family" / f"icon-{i}-small.svg").write_text(moss_svg(d, small=True))
    moss_light = moss_body(DESIGNS[0])
    moss_dark = moss_body(DESIGNS[0], dark=True)
    moss_small = moss_body(DESIGNS[0], small=True)
    gem = body(CODE / "app-icon.svg")
    gem_small = small_gem(gem)
    gem_paper = body(CODE / "app-icon-paper.svg")
    gem_rounded = body(CODE / "app-icon-rounded.svg")
    gem_light_tile = body(CODE / "app-icon-paper.svg").replace('rx="230.4"', "")

    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)

        # MOSS desktop: mac-grid tile (its build/icon.svg), inset PNG set, rounded .ico, dev copies.
        moss_build = ROOT / "apps/moss/build"
        moss_mac = mac_grid(moss_light)
        (moss_build / "icon.svg").write_text(moss_mac + "\n")
        moss_mac_small = mac_grid(moss_small)
        write_pngs(lambda n: moss_mac_small if n <= 32 else moss_mac, moss_build / "icons", tmp, mask="inset")
        write_icns(icns_images(lambda n: moss_mac_small if n <= 32 else moss_mac, tmp, "inset"), moss_build / "icon.icns", tmp)
        write_ico(ico_pngs(lambda n: rounded100(moss_small if n <= 32 else moss_light, "#FFFAF2"), tmp, mask="rounded"), moss_build / "icon.ico")
        dev = svg1024(
            '<defs><clipPath id="t"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath></defs>'
            '<g clip-path="url(#t)"><rect x="100" y="100" width="824" height="824" rx="186" fill="#F6F4EE"/>'
            f'<svg x="212" y="212" width="600" height="600" viewBox="0 0 100 100">{moss_light}</svg></g>'
        )
        (moss_build / "icon-dev.svg").write_text(dev + "\n")
        render(dev, 512, tmp, "moss-dev-dock", "inset").save(moss_build / "dev-dock.png")
        render(dev, 256, tmp, "moss-dev-window", "inset").save(moss_build / "dev-window.png")

        # MOSS's family at runtime (the Dock/window icon the app swaps between) and on the iPhone as alternates.
        fam_dir = moss_build / "family"
        fam_dir.mkdir(exist_ok=True)
        for i, d in enumerate(DESIGNS, 1):
            render(mac_grid(moss_body(d)), 512, tmp, f"fam{i}-light", "inset").save(fam_dir / f"icon-{i}-light.png")
            render(mac_grid(moss_body(d, dark=True)), 512, tmp, f"fam{i}-dark", "inset").save(fam_dir / f"icon-{i}-dark.png")

        # MOSS Code desktop: mac-grid .icns, rounded .ico and Linux set, paper-tile Dev copies.
        code_build = ROOT / "apps/desktop/build"
        code_mac = mac_grid_gem(gem)
        code_mac_small = mac_grid_gem(gem_small)
        write_icns(icns_images(lambda n: code_mac_small if n <= 32 else code_mac, tmp, "inset"), code_build / "icon.icns", tmp)
        write_ico(ico_pngs(lambda n: svg1024(gem_rounded) if n > 32 else svg1024(small_gem(gem_rounded)), tmp, mask="rounded"), code_build / "icon.ico")
        write_pngs(lambda n: svg1024(gem_rounded) if n > 32 else svg1024(small_gem(gem_rounded)), code_build / "icons", tmp, mask="rounded")
        code_res = ROOT / "apps/desktop/resources/icons"
        render(mac_grid_gem(gem_paper), 512, tmp, "code-dev-dock", "inset").save(code_res / "dev-dock.png")
        render(svg1024(gem_paper), 256, tmp, "code-dev-window", "rounded").save(code_res / "dev-window.png")

        # The web companion (MOSS Code's): favicon, PWA and touch icons from the rounded gem.
        web = ROOT / "services/web/src/icons"
        (web / "favicon.svg").write_text((CODE / "app-icon-rounded.svg").read_text())
        rounded_im = render(svg1024(gem_rounded), 1024, tmp, "web-rounded", "rounded")
        rounded_im.resize((192, 192), Image.LANCZOS).save(web / "icon-192.png")
        rounded_im.resize((512, 512), Image.LANCZOS).save(web / "icon-512.png")
        render(svg1024(gem_small), 180, tmp, "apple-touch").convert("RGB").save(web / "apple-touch-icon.png")
        render(svg1024(small_gem(gem_rounded)), 32, tmp, "favicon-32", "rounded").save(web / "favicon-32.png")
        mask = Image.new("RGB", (512, 512), (34, 29, 28))
        rim = rounded_im.resize((410, 410), Image.LANCZOS); mask.paste(rim, (51, 51), rim)
        mask.save(web / "icon-maskable-512.png")

        # iPhone: light, dark and tinted at 1024, opaque squares (iOS rounds them).
        ios_set(ROOT / "apps/ios/Apps/MOSS/Assets.xcassets/AppIcon.appiconset", (MOSS / "app-icon.svg").read_text(), (MOSS / "app-icon-dark.svg").read_text(), tmp)
        for i, d in enumerate(DESIGNS, 1):
            if i > 1:
                ios_set(ROOT / f"apps/ios/Apps/MOSS/Assets.xcassets/AppIcon{i}.appiconset", moss_svg(d), moss_svg(d, dark=True), tmp)
            prev = ROOT / f"apps/ios/Apps/MOSS/Assets.xcassets/AppIconPreview{i}.imageset"
            prev.mkdir(parents=True, exist_ok=True)
            render(moss_svg(d), 180, tmp, f"preview{i}").convert("RGB").save(prev / "preview.png")
            (prev / "Contents.json").write_text(json.dumps({"images": [{"filename": "preview.png", "idiom": "universal", "scale": "1x"}], "info": {"author": "xcode", "version": 1}}, indent=2) + "\n")
        ios_set(ROOT / "apps/ios/Apps/MOSSCode/Assets.xcassets/AppIcon.appiconset", svg1024(gem_light_tile), svg1024(body(CODE / "app-icon.svg").replace("#221D1C", "#100F0E")), tmp)

        # Icon Composer takes the same full-bleed appearance artwork as iOS.
        for folder, product in [("moss", "MOSS"), ("desktop", "MOSSCode")]:
            layers = ROOT / f"apps/{folder}/build/Icon.icon/Assets"
            layers.mkdir(parents=True, exist_ok=True)
            for image in (ROOT / f"apps/ios/Apps/{product}/Assets.xcassets/AppIcon.appiconset").glob("icon-*.png"):
                shutil.copyfile(image, layers / image.name)

        # Android adaptive icons: background colour + foreground vector inside the safe zone.
        write_android(tmp)
    print("app icons written")


def _eye(x, y, w, h, pivot_rot=-6):
    mx, my = 54 + (x - 50) * 0.6, 54 + (y - 50) * 0.6
    return mx, my, w * 0.6 * 1.25, h * 0.6 * 1.25, pivot_rot


def write_android(tmp: pathlib.Path):
    # The 108 dp foreground loses 18 dp on each side under the launcher mask.
    # Both original drawings span 60 dp. Scale paths, strokes and eyes together.
    fit = min(1, (108 - 2 * 18) * MARK_SHARE / 60)
    group = f'<group android:pivotX="54" android:pivotY="54" android:scaleX="{fit:g}" android:scaleY="{fit:g}">'
    # MOSS: gold ball, paper cut, white eyes on the paper background.
    def rounded_rect_path(cx, cy, w, h):
        r = min(w, h) / 2
        x0, x1, y0, y1 = cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2
        return (
            f"M{x0 + r:g},{y0:g} L{x1 - r:g},{y0:g} A{r:g},{r:g} 0 0 1 {x1:g},{y0 + r:g} "
            f"L{x1:g},{y1 - r:g} A{r:g},{r:g} 0 0 1 {x1 - r:g},{y1:g} L{x0 + r:g},{y1:g} "
            f"A{r:g},{r:g} 0 0 1 {x0:g},{y1 - r:g} L{x0:g},{y0 + r:g} A{r:g},{r:g} 0 0 1 {x0 + r:g},{y0:g} Z"
        )

    e1 = _eye(44 - 10.5, 34, 10, 20)
    e2 = _eye(44 + 10.5, 34, 9, 18)
    moss_fg = f'''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
  {group}
    <path android:fillColor="#F6A217"
        android:pathData="M54,24 a30,30 0 1,0 0.1,0 Z" />
    <path android:strokeColor="#FFFAF2" android:strokeWidth="4.2" android:fillColor="#00000000"
        android:pathData="M22.2,75 L85.8,39.6" />
    <group android:rotation="-6" android:pivotX="{e1[0]:g}" android:pivotY="{e1[1]:g}">
        <path android:fillColor="#FFFAF2" android:pathData="{rounded_rect_path(e1[0], e1[1], e1[2], e1[3])}" />
    </group>
    <group android:rotation="-6" android:pivotX="{e2[0]:g}" android:pivotY="{e2[1]:g}">
        <path android:fillColor="#FFFAF2" android:pathData="{rounded_rect_path(e2[0], e2[1], e2[2], e2[3])}" />
    </group>
  </group>
</vector>
'''
    moss_bg = '''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FFFAF2</color>
</resources>
'''
    base = ROOT / "apps/android/moss/src/main/res"
    (base / "drawable/ic_launcher_foreground.xml").write_text(moss_fg)
    (base / "values/ic_launcher.xml").write_text(moss_bg)

    # MOSS Code: the faceted gem on its dark tile (seams are the tile colour), facets as flat fills.
    def pt(x, y):
        return f"{54 + (x - 50) * 0.6:g},{54 + (y - 50) * 0.6:g}"

    gem_pts = " ".join(pt(x, y) for x, y in [(50, 0), (85, 14), (100, 50), (85, 86), (50, 100), (15, 86), (0, 50), (15, 14)])
    f1 = " ".join(pt(x, y) for x, y in [(15, 14), (50, 0), (85, 14), (64, 47)])
    f2 = " ".join(pt(x, y) for x, y in [(64, 47), (85, 14), (100, 50), (85, 86)])
    f3 = " ".join(pt(x, y) for x, y in [(0, 50), (64, 47), (50, 100), (15, 86)])
    seams = f"M{pt(-2, 51)} L{pt(63, 47)} L{pt(86, 10)} M{pt(63, 47)} L{pt(49, 103)}"
    code_fg = f'''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
  {group}
    <path android:fillColor="#F2A81C" android:pathData="M{gem_pts} Z" />
    <path android:fillColor="#FFF7CC" android:fillAlpha="0.72" android:pathData="M{f1} Z" />
    <path android:fillColor="#FFF5C3" android:fillAlpha="0.36" android:pathData="M{f2} Z" />
    <path android:fillColor="#CE5700" android:fillAlpha="0.36" android:pathData="M{f3} Z" />
    <path android:strokeColor="#221D1C" android:strokeWidth="3.6" android:fillColor="#00000000"
        android:pathData="{seams}" />
  </group>
</vector>
'''
    code_bg = '''<?xml version="1.0" encoding="utf-8"?>
<!-- The gem's dark tile (assets/brand/moss-code/app-icon/app-icon.svg), as drawn on iPhone dark. -->
<resources>
    <color name="ic_launcher_background">#221D1C</color>
</resources>
'''
    base = ROOT / "apps/android/code/src/main/res"
    (base / "drawable/ic_launcher_foreground.xml").write_text(code_fg)
    (base / "values/ic_launcher.xml").write_text(code_bg)


if __name__ == "__main__":
    main()
