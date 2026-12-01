#!/usr/bin/env python3
"""Render Barn's eave-A identity exports with headless Chrome."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "source"
EXPORTS = ROOT / "exports"
CHROME = Path(
    os.environ.get(
        "BARN_CHROME",
        os.path.expanduser(
            "~/Library/Caches/ms-playwright/chromium_headless_shell-1208/"
            "chrome-headless-shell-mac-arm64/chrome-headless-shell"
        ),
    )
)
EXPORTS.mkdir(parents=True, exist_ok=True)


def run_chrome(url: str, width: int, height: int, out: Path, *, transparent: bool) -> None:
    cmd = [
        str(CHROME), "--headless", "--hide-scrollbars", "--disable-gpu",
        "--force-device-scale-factor=1", f"--window-size={width},{height}",
        f"--screenshot={out}",
    ]
    if transparent:
        cmd.insert(-1, "--default-background-color=00000000")
    cmd.append(url)
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def render_svg(svg: Path, out: Path, width: int, height: int) -> None:
    wrapper = Path(tempfile.mkstemp(suffix=".html")[1])
    wrapper.write_text(
        "<!doctype html><html><head><style>"
        "html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}"
        "img{display:block;width:100vw;height:100vh;object-fit:contain}"
        f"</style></head><body><img src=\"file://{svg}\"></body></html>",
        encoding="utf-8",
    )
    try:
        run_chrome(f"file://{wrapper}", width, height, out, transparent=True)
    finally:
        wrapper.unlink(missing_ok=True)


def downsample(src: Path, size: int, out: Path) -> None:
    with Image.open(src) as image:
        image.resize((size, size), Image.Resampling.LANCZOS).save(out)


def sync_runtime_assets() -> None:
    app_root = ROOT.parent
    copies = {
        EXPORTS / "barn-app-icon-1024.png": app_root / "build/icon.png",
        EXPORTS / "barn-app-icon.ico": app_root / "build/icon.ico",
        EXPORTS / "barn-app-icon-512.png": app_root / "resources/appIcon.png",
        EXPORTS / "barn-app-icon.ico": app_root / "resources/appIcon.ico",
        EXPORTS / "barn-tray-template-16.png": app_root / "resources/trayTemplate.png",
        EXPORTS / "barn-tray-template-32.png": app_root / "resources/trayTemplate@2x.png",
    }
    for source, destination in copies.items():
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)


def main() -> None:
    primary_icon = EXPORTS / "barn-app-icon-1024.png"
    light_icon = EXPORTS / "barn-app-icon-light-1024.png"
    render_svg(SOURCE / "barn-app-icon.svg", primary_icon, 1024, 1024)
    render_svg(SOURCE / "barn-app-icon-light.svg", light_icon, 1024, 1024)

    for size in (512, 256, 128, 64, 32, 16):
        downsample(primary_icon, size, EXPORTS / f"barn-app-icon-{size}.png")
        downsample(light_icon, size, EXPORTS / f"barn-app-icon-light-{size}.png")

    with Image.open(primary_icon) as image:
        image.save(
            EXPORTS / "barn-app-icon.ico",
            sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
        )

    for name in ("barn-mark.svg", "barn-mark-indigo.svg", "barn-mark-paper.svg"):
        stem = Path(name).stem
        render_svg(SOURCE / name, EXPORTS / f"{stem}-512.png", 512, 512)
        for size in (256, 128, 64, 32, 16):
            render_svg(SOURCE / name, EXPORTS / f"{stem}-{size}.png", size, size)

    for name in ("barn-lockup-horizontal.svg", "barn-lockup-horizontal-reverse.svg"):
        stem = Path(name).stem
        render_svg(SOURCE / name, EXPORTS / f"{stem}.png", 430, 144)
        render_svg(SOURCE / name, EXPORTS / f"{stem}@2x.png", 860, 288)

    render_svg(SOURCE / "barn-lockup-stacked.svg", EXPORTS / "barn-lockup-stacked.png", 320, 224)
    render_svg(SOURCE / "barn-lockup-stacked.svg", EXPORTS / "barn-lockup-stacked@2x.png", 640, 448)
    render_svg(SOURCE / "barn-tray-template.svg", EXPORTS / "barn-tray-template-16.png", 16, 16)
    render_svg(SOURCE / "barn-tray-template.svg", EXPORTS / "barn-tray-template-32.png", 32, 32)

    run_chrome(
        f"file://{ROOT / 'brand-board.html'}",
        1600,
        980,
        EXPORTS / "barn-brand-board.png",
        transparent=False,
    )
    sync_runtime_assets()
    print(f"rendered exports and synced runtime assets")


if __name__ == "__main__":
    main()
