#!/usr/bin/env python3
"""Android 工程静态自检（本机无 Android SDK，用静态校验替代编译）。

检查项：
  1. 所有 XML 是否 well-formed
  2. Manifest / layout 中的 @类型/名称 引用是否都有对应资源
  3. Kotlin 中 R.类型.名称 是否有对应资源
  4. Manifest 里声明的 Activity/Service 类文件是否存在
"""
import os
import re
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID = os.path.join(ROOT, "android")
MAIN = os.path.join(ANDROID, "app", "src", "main")
RES = os.path.join(MAIN, "res")

problems = []

# ---------- 1. XML well-formed ----------
xml_files = []
for dirpath, _, filenames in os.walk(MAIN):
    for f in filenames:
        if f.endswith(".xml"):
            xml_files.append(os.path.join(dirpath, f))

for path in xml_files:
    try:
        ET.parse(path)
    except Exception as e:
        problems.append("XML 解析失败 %s: %s" % (os.path.relpath(path, ROOT), e))

# ---------- 2. 收集资源 ----------
resources = {"string": set(), "color": set(), "style": set(), "layout": set(),
             "drawable": set(), "mipmap": set(), "xml": set(), "dimen": set()}

for f in os.listdir(os.path.join(RES, "values")):
    if not f.endswith(".xml"):
        continue
    root = ET.parse(os.path.join(RES, "values", f)).getroot()
    for child in root:
        tag = child.tag
        name = child.get("name")
        if not name:
            continue
        if tag in resources:
            resources[tag].add(name)

for dirname, kind in (("layout", "layout"), ("drawable", "drawable"),
                      ("xml", "xml"), ("mipmap-anydpi-v26", "mipmap")):
    d = os.path.join(RES, dirname)
    if os.path.isdir(d):
        for f in os.listdir(d):
            if f.endswith(".xml") or f.endswith(".png"):
                resources[kind].add(os.path.splitext(f)[0])

# ---------- 3. XML 中的 @引用 ----------
REF = re.compile(r'@(\+)?(android:)?([a-z]+)/([A-Za-z0-9_.]+)')
for path in xml_files:
    text = open(path, encoding="utf-8").read()
    for _plus, android_prefix, kind, name in REF.findall(text):
        if android_prefix:          # @android:style/... 等系统资源不校验
            continue
        if kind in ("android", "id"):
            continue
        if kind not in resources:
            continue
        if name not in resources[kind]:
            problems.append("%s 引用了不存在的资源 @%s/%s"
                            % (os.path.relpath(path, ROOT), kind, name))

# ---------- 4. Kotlin 中的 R 引用 ----------
# 排除 android.R.xxx（系统资源），只校验本工程 R
KREF = re.compile(r'(?<!android\.)\bR\.([a-z]+)\.([A-Za-z0-9_]+)')
kt_dir = os.path.join(MAIN, "java", "com", "fnos", "walkie")
for f in sorted(os.listdir(kt_dir)):
    if not f.endswith(".kt"):
        continue
    text = open(os.path.join(kt_dir, f), encoding="utf-8").read()
    for kind, name in KREF.findall(text):
        if kind not in resources:
            continue
        if name not in resources[kind]:
            problems.append("%s 引用了不存在的资源 R.%s.%s" % (f, kind, name))

# ---------- 5. Manifest 组件类是否存在 ----------
manifest = os.path.join(MAIN, "AndroidManifest.xml")
mtext = open(manifest, encoding="utf-8").read()
for comp in re.findall(r'android:name="\.([A-Za-z0-9_]+)"', mtext):
    if not os.path.exists(os.path.join(kt_dir, comp + ".kt")):
        problems.append("Manifest 声明的组件缺少源码：%s.kt" % comp)

# ---------- 6. 关键文件存在性 ----------
for required in ("settings.gradle.kts", "build.gradle.kts", "app/build.gradle.kts",
                 "gradle/wrapper/gradle-wrapper.properties"):
    if not os.path.exists(os.path.join(ANDROID, required)):
        problems.append("缺少构建文件：" + required)

print("XML 文件:", len(xml_files))
print("资源统计:", {k: len(v) for k, v in resources.items()})
print("Kotlin 文件:", len([f for f in os.listdir(kt_dir) if f.endswith(".kt")]))

if problems:
    print("\n发现问题:")
    for p in problems:
        print("  ✗", p)
    sys.exit(1)

print("\nAndroid 工程静态自检通过 ✓")
