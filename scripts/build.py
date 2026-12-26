#!/usr/bin/env python3
"""Build the installable ZIP and, optionally, a separate source archive."""

import argparse
import json
import re
import subprocess
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

PROJECT = Path(__file__).resolve().parents[1]
PLUGIN = PROJECT / "plugin"
MANIFEST = (PLUGIN / "manifest.json").read_bytes()
METADATA = json.loads(MANIFEST)
SLUG = "medication-log"
STEM = SLUG + "-" + METADATA["version"]
LICENSE_FILES = ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md")
SOURCE_FILES = LICENSE_FILES + (
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".gitignore",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/images/calendar-demo.png",
    "docs/images/quick-entry-demo.png",
    "README.md",
    "README.de.md",
    "package.json",
    "package-lock.json",
    "plugin/i18n.mjs",
    "plugin/app.js",
    "plugin/export-ui.js",
    "plugin/index.html",
    "plugin/icon.svg",
    "plugin/manifest.json",
    "plugin/model.mjs",
    "plugin/stock-ui.js",
    "plugin/schedule-ui.js",
    "plugin/pdf.mjs",
    "plugin/style.css",
    "scripts/build.py",
    "tests/model.test.mjs",
    "tests/test_plugin.py",
)


def compact_translations(page, catalog, script):
    """Shorten internal message keys only in the install bundle."""
    declaration = re.compile(r'^(    )([a-zA-Z]\w*)(: ")', re.MULTILINE)
    keys = dict.fromkeys(match[2] for match in declaration.finditer(catalog))
    aliases = {key: f"k{index:x}" for index, key in enumerate(keys)}
    catalog = declaration.sub(lambda m: m[1] + aliases[m[2]] + m[3], catalog)
    page = re.sub(r'(data-i18n(?:-label)?=")([a-zA-Z]\w*)(")',
                  lambda m: m[1] + aliases[m[2]] + m[3], page)
    script = re.sub(r"(\bt\(')([a-zA-Z]\w*)('\))",
                    lambda m: m[1] + aliases[m[2]] + m[3], script)
    return page, catalog + "\n" + script


def inline_html():
    page = (PLUGIN / "index.html").read_text(encoding="utf-8")
    css = (PLUGIN / "style.css").read_text(encoding="utf-8")
    # Compact indentation in the bundled markup and CSS to keep the host's size limit.
    page = "\n".join(line.lstrip() for line in page.splitlines() if line.strip())
    css = re.sub(r"\s*([{};])\s*", r"\1", css).strip()
    model = (PLUGIN / "model.mjs").read_text(encoding="utf-8")
    model = model.removeprefix("import { locale, t } from './i18n.mjs';\n")
    scripts = ("pdf.mjs", "stock-ui.js", "schedule-ui.js", "export-ui.js", "app.js")
    script = model + "\n" + "\n".join((PLUGIN / name).read_text(encoding="utf-8") for name in scripts)
    page, script = compact_translations(page, (PLUGIN / "i18n.mjs").read_text(encoding="utf-8"), script)
    terser = PROJECT / "node_modules" / "terser" / "bin" / "terser"
    if not terser.is_file():
        raise SystemExit("Run npm ci --ignore-scripts before building.")
    script = subprocess.run(["node", str(terser), "--module", "--compress", "passes=2", "--mangle"], input=script,
                            capture_output=True, encoding="utf-8", check=True).stdout
    if "</script" in script.casefold() or "</style" in css.casefold():
        raise ValueError("inline code contains a closing HTML tag")
    html = (page.replace("/* BUILD:STYLE */", css)
            .replace("/* BUILD:SCRIPT */", script).encode("utf-8"))
    if len(html) > 1024 * 1024:
        raise ValueError(f"index.html ({len(html)} bytes) exceeds the 1 MiB host limit")
    return html


def pack(target, files):
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "w", compression=ZIP_STORED) as archive:
        for name, data in sorted(files.items()):
            info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, default=PROJECT / "dist")
    parser.add_argument("--source", action="store_true", help="also package the source")
    args = parser.parse_args()
    print(pack(args.out_dir / (STEM + ".zip"), {
        **{name: (PROJECT / name).read_bytes() for name in LICENSE_FILES},
        "manifest.json": MANIFEST,
        "index.html": inline_html(),
        METADATA["icon"]: (PLUGIN / METADATA["icon"]).read_bytes(),
    }))
    if args.source:
        print(pack(args.out_dir / (STEM + "-source.zip"), {
            SLUG + "/" + name: (PROJECT / name).read_bytes()
            for name in SOURCE_FILES
        }))


if __name__ == "__main__":
    main()
