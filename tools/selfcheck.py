#!/usr/bin/env python3
"""静态自检：前端 DOM id 引用一致性 + 资源引用完整性。"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")

html = open(os.path.join(PUB, "index.html"), encoding="utf-8").read()
app = open(os.path.join(PUB, "app.js"), encoding="utf-8").read()

html_ids = set(re.findall(r'id="([^"]+)"', html))
used = set(re.findall(r"\$\('#([A-Za-z0-9_-]+)'", app)) | set(re.findall(r'\$\("#([A-Za-z0-9_-]+)"', app))

missing = sorted(used - html_ids)
unused = sorted(html_ids - used)

problems = []
if missing:
    problems.append("app.js 引用了 HTML 中不存在的 id：" + ", ".join(missing))

# 资源引用检查
refs = re.findall(r'(?:href|src)="([^"#]+)"', html)
for r in refs:
    if r.startswith("http") or r.startswith("//"):
        continue
    p = os.path.join(PUB, r)
    if not os.path.exists(p):
        problems.append("index.html 引用了不存在的资源：" + r)

# ES 模块 import 检查
for m in re.findall(r"from '([^']+)'", app):
    if m.startswith("."):
        p = os.path.normpath(os.path.join(PUB, m))
        if not os.path.exists(p):
            problems.append("app.js import 的文件不存在：" + m)

# manifest 图标检查
mf = open(os.path.join(PUB, "manifest.webmanifest"), encoding="utf-8").read()
for m in re.findall(r'"src":\s*"([^"]+)"', mf):
    if not os.path.exists(os.path.join(PUB, m)):
        problems.append("manifest 引用的图标不存在：" + m)

print("HTML 中 id 数量:", len(html_ids))
print("app.js 引用 id 数量:", len(used))
if unused:
    print("未被脚本使用的 id（可忽略）:", ", ".join(unused))

if problems:
    print("\n发现问题:")
    for p in problems:
        print("  ✗", p)
    sys.exit(1)

print("\n自检通过 ✓")
