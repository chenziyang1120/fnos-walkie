#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 1024 源图生成 iOS AppIcon 资产集（iPhone / iPad / App Store 全尺寸）。

用法（在工程根目录）：
    python tools/make-ios-icon.py

说明：
- iOS 图标必须不透明、且不要自带圆角（系统会自动裁），这里统一铺深色底再合成。
- 输出到 ios/FnOSWalkie/Assets.xcassets/AppIcon.appiconset/，XcodeGen 会把 .xcassets 自动纳入 Resources。
"""
import json
import os

from PIL import Image

SRC = "public/icons/set/icon-1024.png"
ASSETS = "ios/FnOSWalkie/Assets.xcassets"
OUT = os.path.join(ASSETS, "AppIcon.appiconset")
BG = (9, 17, 30)  # 与图标深空蓝底一致，避免透明区变黑块

# (idiom, size, scale, pixels)
SPECS = [
    ("iphone", "20x20", 2, 40),
    ("iphone", "20x20", 3, 60),
    ("iphone", "29x29", 2, 58),
    ("iphone", "29x29", 3, 87),
    ("iphone", "40x40", 2, 80),
    ("iphone", "40x40", 3, 120),
    ("iphone", "60x60", 2, 120),
    ("iphone", "60x60", 3, 180),
    ("ipad", "20x20", 1, 20),
    ("ipad", "20x20", 2, 40),
    ("ipad", "29x29", 1, 29),
    ("ipad", "29x29", 2, 58),
    ("ipad", "40x40", 1, 40),
    ("ipad", "40x40", 2, 80),
    ("ipad", "76x76", 1, 76),
    ("ipad", "76x76", 2, 152),
    ("ipad", "83.5x83.5", 2, 167),
    ("ios-marketing", "1024x1024", 1, 1024),
]


def main():
    if not os.path.isfile(SRC):
        raise SystemExit("找不到源图: " + SRC)

    os.makedirs(OUT, exist_ok=True)

    raw = Image.open(SRC).convert("RGBA")
    if raw.size != (1024, 1024):
        raw = raw.resize((1024, 1024), Image.LANCZOS)

    # 拍平到不透明底，iOS 图标不允许 alpha
    flat = Image.new("RGB", raw.size, BG)
    flat.paste(raw, mask=raw.split()[-1])

    images = []
    for idiom, size, scale, px in SPECS:
        name = "icon-%s-%s@%dx.png" % (idiom, size, scale)
        img = flat.resize((px, px), Image.LANCZOS)
        img.save(os.path.join(OUT, name), "PNG", optimize=True)
        images.append({
            "filename": name,
            "idiom": idiom,
            "scale": "%dx" % scale,
            "size": size,
        })
        print("  %-34s %dx%d" % (name, px, px))

    contents = {"images": images, "info": {"author": "xcode", "version": 1}}
    with open(os.path.join(OUT, "Contents.json"), "w", encoding="utf-8") as f:
        json.dump(contents, f, ensure_ascii=False, indent=2)

    # Asset 目录必须有根 Contents.json，否则 Xcode 不认
    root = {"info": {"author": "xcode", "version": 1}}
    with open(os.path.join(ASSETS, "Contents.json"), "w", encoding="utf-8") as f:
        json.dump(root, f, ensure_ascii=False, indent=2)

    print("\n生成完成: %s（%d 个尺寸）" % (OUT, len(images)))


if __name__ == "__main__":
    main()
