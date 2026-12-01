# Barn identity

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

## Runtime mapping

- `build/icon.png` and `build/icon.ico` — packaged application and installer icons
- `resources/appIcon.png` and `resources/appIcon.ico` — Dock, window, About, and notification icons
- `resources/trayTemplate.png` and `resources/trayTemplate@2x.png` — menu-bar template icons

Run `python3 brand/render.py` after changing the mark to regenerate and sync all runtime assets.
