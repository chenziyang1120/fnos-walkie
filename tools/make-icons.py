#!/usr/bin/env python3
"""生成 PWA 图标 PNG（无第三方依赖，手写 PNG 编码 + 4x4 超采样抗锯齿）。

用法： python tools/make-icons.py public/icons
"""
import math
import os
import struct
import sys
import zlib

BG = (15, 27, 45)
ACCENT = (46, 230, 168)
WHITE = (232, 238, 252)


def png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path: str, width: int, height: int, rows: list) -> None:
    raw = b"".join(b"\x00" + bytes(row) for row in rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    data = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", zlib.compress(raw, 9))
        + png_chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(data)


# ---- 归一化坐标(0~1)下的形状判定 ----

def in_capsule(u, v, cx, y0, y1, r):
    cy = min(max(v, y0), y1)
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r


def in_ring_lower(u, v, cx, cy, r_out, r_in):
    if v < cy:
        return False
    d = math.hypot(u - cx, v - cy)
    return r_in <= d <= r_out


def in_rect(u, v, x0, x1, y0, y1, r=0.0):
    if r <= 0:
        return x0 <= u <= x1 and y0 <= v <= y1
    cx = min(max(u, x0 + r), x1 - r)
    cy = min(max(v, y0 + r), y1 - r)
    if x0 <= u <= x1 and y0 <= v <= y1:
        return (u - cx) ** 2 + (v - cy) ** 2 <= r * r or (x0 + r <= u <= x1 - r) or (y0 + r <= v <= y1 - r)
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r


def mic_coverage(u, v):
    """返回该点被话筒图形覆盖的形状（0=无, 1=强调色, 2=白色）"""
    if in_capsule(u, v, 0.5, 0.337, 0.463, 0.082):
        return 1
    if in_ring_lower(u, v, 0.5, 0.42, 0.196, 0.152):
        return 2
    if in_rect(u, v, 0.474, 0.526, 0.615, 0.738):
        return 2
    if in_rect(u, v, 0.325, 0.675, 0.735, 0.777, 0.021):
        return 2
    return 0


def render(size: int, scale: float) -> list:
    rows = []
    samples = 4
    inv = 1.0 / samples
    total = samples * samples
    for y in range(size):
        row = bytearray()
        for x in range(size):
            bg_hit = 0
            accent_hit = 0
            white_hit = 0
            for sy in range(samples):
                for sx in range(samples):
                    px = (x + (sx + 0.5) * inv) / size
                    py = (y + (sy + 0.5) * inv) / size
                    # 内容缩放（maskable 需要留安全区）
                    u = (px - 0.5) / scale + 0.5
                    v = (py - 0.5) / scale + 0.5
                    kind = 0
                    if 0.0 <= u <= 1.0 and 0.0 <= v <= 1.0:
                        kind = mic_coverage(u, v)
                    if kind == 1:
                        accent_hit += 1
                    elif kind == 2:
                        white_hit += 1
                    else:
                        bg_hit += 1
            r = (ACCENT[0] * accent_hit + WHITE[0] * white_hit + BG[0] * bg_hit) / total
            g = (ACCENT[1] * accent_hit + WHITE[1] * white_hit + BG[1] * bg_hit) / total
            b = (ACCENT[2] * accent_hit + WHITE[2] * white_hit + BG[2] * bg_hit) / total
            row += bytes((int(r + 0.5), int(g + 0.5), int(b + 0.5), 255))
        rows.append(row)
    return rows


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "public/icons"
    os.makedirs(out_dir, exist_ok=True)
    targets = [
        ("icon-192.png", 192, 1.0),
        ("icon-512.png", 512, 1.0),
        ("icon-maskable-512.png", 512, 0.72),
    ]
    for name, size, scale in targets:
        path = os.path.join(out_dir, name)
        write_png(path, size, size, render(size, scale))
        print("wrote", path, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main()
