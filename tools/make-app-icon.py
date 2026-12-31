#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成对讲机 App 图标（全套尺寸）。

设计：纯几何绘制（圆角机身 + 天线 + 喇叭格栅 + 三道声波），
不使用任何第三方字体、图标库或图片素材，无版权风险。

用法：
    python -m pip install pillow
    python tools/make-app-icon.py [输出目录]

默认输出到 <项目>/public/icons，额外尺寸写到 <输出目录>/set/。
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

BASE = 1024
SS = 4                      # 超采样倍数
S = BASE * SS
U = S / 1024.0

GREEN = (46, 230, 168)
WHITE = (244, 248, 255)


def vgrad(size, c1, c2):
    img = Image.new("RGB", (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        d.line([(0, y), (size, y)], fill=(
            int(c1[0] + (c2[0] - c1[0]) * t),
            int(c1[1] + (c2[1] - c1[1]) * t),
            int(c1[2] + (c2[2] - c1[2]) * t),
        ))
    return img


def glow(size, center, radius, color, blur):
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    d.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=color)
    return layer.filter(ImageFilter.GaussianBlur(blur))


def body_shape(size, body, screen, screen_line, grill, side, simplify=False):
    """对讲机本体：全部不透明色块（PIL 直接 draw 半透明会替换像素而非混合）"""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    u = size / 1024.0

    d.rounded_rectangle([578 * u, 132 * u, 612 * u, 300 * u], radius=17 * u, fill=body)
    d.rounded_rectangle([300 * u, 282 * u, 656 * u, 812 * u], radius=92 * u, fill=body)
    d.rounded_rectangle([330 * u, 312 * u, 626 * u, 474 * u], radius=36 * u, fill=screen)

    if simplify:
        d.rounded_rectangle([356 * u, 620 * u, 600 * u, 656 * u], radius=18 * u, fill=grill)
        d.rounded_rectangle([356 * u, 700 * u, 600 * u, 736 * u], radius=18 * u, fill=grill)
    else:
        d.rounded_rectangle([360 * u, 348 * u, 470 * u, 366 * u], radius=9 * u, fill=screen_line)
        d.rounded_rectangle([360 * u, 392 * u, 534 * u, 410 * u], radius=9 * u, fill=screen_line)
        for i in range(3):
            y = (604 + i * 58) * u
            d.rounded_rectangle([356 * u, y, 600 * u, y + 24 * u], radius=12 * u, fill=grill)

    d.rounded_rectangle([292 * u, 486 * u, 312 * u, 618 * u], radius=10 * u, fill=side)
    return layer


def wave_arcs(size, color, cx=760, cy=524, thin=False):
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    u = size / 1024.0
    radii = [84, 134, 184] if not thin else [96, 168]
    for i, r in enumerate(radii):
        a = 240 - i * 72
        box = [(cx - r) * u, (cy - r) * u, (cx + r) * u, (cy + r) * u]
        d.arc(box, start=-48, end=48, fill=color + (a,), width=int(20 * u))
    return layer


def shadow_of(layer, size, color, blur_ratio=0.020, alpha_mul=0.55, offset=(0, 0.014)):
    a = layer.split()[3].filter(ImageFilter.GaussianBlur(size * blur_ratio))
    a = a.point(lambda v: int(v * alpha_mul))
    sh = Image.new("RGBA", (size, size), color + (255,))
    sh.putalpha(a)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(sh, (int(size * offset[0]), int(size * offset[1])))
    return out


def scheme_a(simplify=False, pad=1.0):
    img = vgrad(S, (9, 17, 30), (22, 52, 84)).convert("RGBA")
    img = Image.alpha_composite(img, glow(S, (int(S * 0.70), int(S * 0.26)), int(S * 0.46), (46, 230, 168, 46), S * 0.08))
    img = Image.alpha_composite(img, glow(S, (int(S * 0.26), int(S * 0.88)), int(S * 0.40), (40, 110, 255, 26), S * 0.09))

    body = body_shape(S, GREEN, (12, 40, 52), (38, 104, 110), (9, 26, 34), (23, 178, 132), simplify)
    content = Image.alpha_composite(body, wave_arcs(S, GREEN, thin=simplify))
    img = Image.alpha_composite(img, shadow_of(content, S, (0, 0, 0)))
    img = Image.alpha_composite(img, content)
    d = ImageDraw.Draw(img)
    d.ellipse([590 * U, 96 * U, 636 * U, 142 * U], fill=WHITE)
    return _pad(img, pad)


def scheme_b(simplify=False, pad=1.0):
    img = vgrad(S, (13, 148, 116), (7, 92, 80)).convert("RGBA")
    img = Image.alpha_composite(img, glow(S, (int(S * 0.64), int(S * 0.20)), int(S * 0.44), (255, 255, 255, 36), S * 0.09))
    img = Image.alpha_composite(img, glow(S, (int(S * 0.18), int(S * 0.92)), int(S * 0.40), (0, 52, 44, 60), S * 0.10))

    body = body_shape(S, WHITE, (10, 84, 72), (58, 142, 126), (8, 74, 64), (206, 232, 224), simplify)
    content = Image.alpha_composite(body, wave_arcs(S, WHITE, thin=simplify))
    img = Image.alpha_composite(img, shadow_of(content, S, (0, 48, 40), alpha_mul=0.5))
    img = Image.alpha_composite(img, content)
    d = ImageDraw.Draw(img)
    d.ellipse([590 * U, 96 * U, 636 * U, 142 * U], fill=(255, 205, 92))
    return _pad(img, pad)


def _pad(img, pad):
    """maskable 用：内容缩到 1/pad，四周补底色"""
    if pad <= 1.0:
        return img
    w = int(S / pad)
    small = img.resize((w, w), Image.LANCZOS)
    bgc = img.getpixel((2, 2))[:3]
    canvas = Image.new("RGBA", (S, S), bgc + (255,))
    off = (S - w) // 2
    canvas.paste(small, (off, off), small)
    return canvas


def export(img, path, size, simplify=False):
    out = img.convert("RGB").resize((size, size), Image.LANCZOS)
    out.save(path, "PNG", optimize=True)
    return out


def rounded(img, size=1024, radius_ratio=0.225):
    """展示用圆角图（透明背景，非 iOS 资源）"""
    base = img.convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size * SS, size * SS), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size * SS - 1, size * SS - 1], radius=int(size * SS * radius_ratio), fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    return out


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    default_out = os.path.join(os.path.dirname(here), "public", "icons")
    out_dir = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else default_out
    set_dir = os.path.join(out_dir, "set")
    os.makedirs(set_dir, exist_ok=True)

    # 主方案 A：PWA 直接引用的三个文件
    full_a = scheme_a()
    export(full_a, os.path.join(out_dir, "icon-192.png"), 192)
    export(full_a, os.path.join(out_dir, "icon-512.png"), 512)
    export(scheme_a(pad=1.25), os.path.join(out_dir, "icon-maskable-512.png"), 512)

    # 全套尺寸
    small_a = scheme_a(simplify=True)
    sizes = [1024, 512, 192, 180, 167, 152, 144, 120, 96, 87, 80, 72, 60, 58, 48, 40]
    for s in sizes:
        export(full_a if s > 96 else small_a, os.path.join(set_dir, "icon-%d.png" % s), s)
    export(scheme_a(pad=1.25), os.path.join(set_dir, "icon-maskable-512.png"), 512)

    # 备选方案 B
    export(scheme_b(), os.path.join(set_dir, "icon-b-1024.png"), 1024)
    export(scheme_b(), os.path.join(set_dir, "icon-b-512.png"), 512)
    export(scheme_b(simplify=True), os.path.join(set_dir, "icon-b-192.png"), 192)

    # 展示用圆角图
    rounded(full_a).save(os.path.join(set_dir, "icon-round-preview.png"), "PNG", optimize=True)
    rounded(scheme_b()).save(os.path.join(set_dir, "icon-b-round-preview.png"), "PNG", optimize=True)

    print("输出目录:", out_dir)
    for name in sorted(os.listdir(out_dir)):
        p = os.path.join(out_dir, name)
        if os.path.isfile(p):
            print("  %-24s %6d B" % (name, os.path.getsize(p)))
    print("  套装尺寸:", len(os.listdir(set_dir)), "个文件（见 set/）")


if __name__ == "__main__":
    main()
