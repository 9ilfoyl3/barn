#!/usr/bin/env python3
"""Generate Barn's eave-A identity assets.

The symbol is a single symmetric roof fold: two eaves rise to one point. It
deliberately uses one silhouette so the mark stays legible from app icon to
menu bar.
"""

from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "source"
FONT_PATH = (
    ROOT.parent
    / "node_modules/@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2"
)

INK = "#20201E"
PAPER = "#F7F7F2"
INDIGO = "#4F5FD6"
WHITE = "#FFFFFF"

# Symmetric eave fold on a 160 x 160 canvas. Bounding box: x 18–142, y 29–119.
A_PATH = "M18 119 33 105 80 29l47 76 15 14h-30L80 66l-32 53H18Z"


def svg_document(width: int, height: int, viewbox: str, body: str, defs: str = "") -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="{viewbox}" fill="none">
  <title>Barn</title>
  <desc>Barn personal local Agent eave-A identity</desc>{defs}
{body}
</svg>
'''


def mark(fill: str, *, x: float = 0, y: float = 0, scale: float = 1) -> str:
    # Vertically center the 124 x 90 roof silhouette inside the 160 canvas.
    return (
        f'  <g transform="translate({x} {y}) scale({scale})">\n'
        f'    <path transform="translate(0 6)" fill="{fill}" d="{A_PATH}"/>\n'
        f'  </g>'
    )


def load_wordmark_paths(text: str = "Barn") -> tuple[list[tuple[float, str]], float, int]:
    font = instantiateVariableFont(TTFont(FONT_PATH), {"wght": 640}, inplace=True)
    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap()
    upem = font["head"].unitsPerEm
    tracking = -0.043 * upem
    cursor = 0.0
    paths: list[tuple[float, str]] = []
    for char in text:
        glyph_name = cmap[ord(char)]
        pen = SVGPathPen(glyph_set)
        glyph_set[glyph_name].draw(pen)
        paths.append((cursor, pen.getCommands()))
        cursor += font["hmtx"][glyph_name][0] + tracking
    return paths, cursor - tracking, upem


def wordmark(
    x: float,
    baseline: float,
    font_size: float,
    fill: str,
    *,
    centered_width: float | None = None,
) -> str:
    paths, width_units, upem = load_wordmark_paths()
    scale = font_size / upem
    width = width_units * scale
    if centered_width is not None:
        x = (centered_width - width) / 2
    glyphs = "\n".join(
        f'      <path d="{path}" transform="translate({cursor:.2f} 0)"/>'
        for cursor, path in paths
    )
    return f'''  <g id="barn-wordmark" fill="{fill}" transform="translate({x:.2f} {baseline:.2f}) scale({scale:.7f} {-scale:.7f})">
{glyphs}
  </g>'''


def descriptor(
    x: float,
    y: float,
    size: float,
    fill: str,
    *,
    anchor: str = "start",
    text: str = "PERSONAL LOCAL AGENT",
) -> str:
    return (
        f'  <text x="{x}" y="{y}" fill="{fill}" font-family="Public Sans, -apple-system, BlinkMacSystemFont, sans-serif" '
        f'font-size="{size}" font-weight="580" letter-spacing="{size * 0.17:.2f}" text-anchor="{anchor}">{escape(text)}</text>'
    )


def write_marks() -> None:
    variants = {
        "barn-mark.svg": INK,
        "barn-mark-indigo.svg": INDIGO,
        "barn-mark-paper.svg": PAPER,
    }
    for name, fill in variants.items():
        body = mark(fill)
        (SOURCE / name).write_text(svg_document(160, 160, "0 0 160 160", body), encoding="utf-8")


def write_lockups() -> None:
    light = f'''{mark(INK, x=8, y=19, scale=.84)}
{wordmark(145, 91, 74, INK)}
{descriptor(148, 118, 9.2, "#72726B")}'''
    (SOURCE / "barn-lockup-horizontal.svg").write_text(
        svg_document(430, 144, "0 0 430 144", light), encoding="utf-8"
    )

    dark = f'''{mark(PAPER, x=8, y=19, scale=.84)}
{wordmark(145, 91, 74, PAPER)}
{descriptor(148, 118, 9.2, "#AAAAA2")}'''
    (SOURCE / "barn-lockup-horizontal-reverse.svg").write_text(
        svg_document(430, 144, "0 0 430 144", dark), encoding="utf-8"
    )

    stacked = f'''{mark(INK, x=112, y=11, scale=.7)}
{wordmark(0, 174, 52, INK, centered_width=320)}
{descriptor(160, 200, 8.2, "#72726B", anchor="middle")}'''
    (SOURCE / "barn-lockup-stacked.svg").write_text(
        svg_document(320, 224, "0 0 320 224", stacked), encoding="utf-8"
    )


def app_icon(*, light_tile: bool = False) -> str:
    if light_tile:
        tile = PAPER
        edge = INK
        edge_opacity = ".055"
        fill = INDIGO
    else:
        tile = INK
        edge = WHITE
        edge_opacity = ".065"
        fill = PAPER

    body = f'''  <rect x="100" y="100" width="824" height="824" rx="188" fill="{tile}"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="186.5" fill="none" stroke="{edge}" stroke-opacity="{edge_opacity}" stroke-width="3"/>
{mark(fill, x=128, y=128, scale=4.8)}'''
    return svg_document(1024, 1024, "0 0 1024 1024", body)


def write_app_icons() -> None:
    (SOURCE / "barn-app-icon.svg").write_text(app_icon(light_tile=False), encoding="utf-8")
    (SOURCE / "barn-app-icon-light.svg").write_text(app_icon(light_tile=True), encoding="utf-8")


def write_tray() -> None:
    body = mark(INK)
    (SOURCE / "barn-tray-template.svg").write_text(
        svg_document(16, 16, "0 0 160 160", body), encoding="utf-8"
    )


def write_readme() -> None:
    text = '''# Barn identity

A symmetric eave fold that reads as the letter A. The mark uses one silhouette
and no secondary modules.

## Palette

- Barn Ink — `#20201E`
- Barn Paper — `#F7F7F2`
- Barn Indigo — `#4F5FD6`
- Barn White — `#FFFFFF`

## Sources

- `barn-mark.svg` — primary ink mark
- `barn-mark-indigo.svg` — indigo accent mark
- `barn-mark-paper.svg` — reverse mark
- `barn-lockup-horizontal.svg` — primary horizontal lockup
- `barn-lockup-horizontal-reverse.svg` — reverse horizontal lockup
- `barn-lockup-stacked.svg` — stacked lockup
- `barn-app-icon.svg` — primary dark app tile
- `barn-app-icon-light.svg` — light app tile
- `barn-tray-template.svg` — macOS menu-bar template glyph

The wordmark is outlined from Public Sans Variable at weight 640.
'''
    (ROOT / "README.md").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    SOURCE.mkdir(parents=True, exist_ok=True)
    write_marks()
    write_lockups()
    write_app_icons()
    write_tray()
    write_readme()
    print(f"wrote assets to {SOURCE}")
