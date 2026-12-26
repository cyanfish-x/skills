#!/usr/bin/env python3
"""Deterministic helper for Living Context:
1. Checks broken relative markdown links and heading anchors.
2. Matches git changed files against assertion headers (`适用:` / `重评:`) to surface records needing re-verification.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Iterable

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except (AttributeError, ValueError):
    pass

LINK_RE = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$", re.MULTILINE)
ASSERTION_RE = re.compile(r"(?:适用|重评)\s*[:：]\s*(.+)")
SKIP_PREFIXES = ("http://", "https://", "mailto:", "file://", "conversation://", "tel:")
SKIP_DIRS = {"node_modules", "dist", "build", "target", "venv", "__pycache__"}


def strip_fenced_code(content: str) -> str:
    """Replace fenced code blocks with equal newline counts to preserve line numbers."""
    return re.sub(
        r"```[\s\S]*?```",
        lambda m: "\n" * m.group(0).count("\n"),
        content,
    )


def slugify_heading(text: str) -> str:
    """Approximate GitHub-style heading anchor slug supporting CJK and ASCII."""
    cleaned = re.sub(r"[`*_~]", "", text).strip().lower()
    cleaned = re.sub(r"[^\w\s\-\u4e00-\u9fff]", "", cleaned)
    return re.sub(r"\s+", "-", cleaned)


def extract_anchors(md_path: Path) -> set[str]:
    """Return normalized heading anchors for a markdown file."""
    try:
        content = md_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return set()
    content = strip_fenced_code(content)
    anchors: set[str] = set()
    for match in HEADING_RE.finditer(content):
        slug = slugify_heading(match.group(1))
        if slug:
            anchors.add(slug)
    return anchors


def iter_markdown_files(roots: Iterable[Path]) -> list[Path]:
    """Collect markdown files under given files or directories."""
    files: list[Path] = []
    for root in roots:
        if root.is_file() and root.suffix.lower() == ".md":
            files.append(root)
        elif root.is_dir():
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [
                    d for d in dirnames if not d.startswith(".") and d not in SKIP_DIRS
                ]
                for name in filenames:
                    if name.lower().endswith(".md"):
                        files.append(Path(dirpath) / name)
    return sorted(set(files))


def check_links(md_files: list[Path]) -> list[str]:
    """Return human-readable errors for broken relative links or missing anchors."""
    errors: list[str] = []
    anchor_cache: dict[Path, set[str]] = {}

    for md_file in md_files:
        content = md_file.read_text(encoding="utf-8", errors="replace")
        # Strip fenced code blocks while preserving line numbers so reported lines stay exact.
        stripped = strip_fenced_code(content)
        for idx, line in enumerate(stripped.splitlines(), start=1):
            for match in LINK_RE.finditer(line):
                raw_target = match.group(1).strip("<>")
                if not raw_target or raw_target.startswith(SKIP_PREFIXES):
                    continue

                if raw_target.startswith("#"):
                    target_file = md_file
                    anchor = raw_target[1:]
                else:
                    path_part, _, anchor = raw_target.partition("#")
                    target_file = (md_file.parent / path_part).resolve()

                if not target_file.exists():
                    errors.append(f"{md_file}:{idx}: broken link -> {raw_target}")
                    continue

                if anchor and target_file.suffix.lower() == ".md":
                    if target_file not in anchor_cache:
                        anchor_cache[target_file] = extract_anchors(target_file)
                    norm_anchor = slugify_heading(anchor)
                    if norm_anchor and norm_anchor not in anchor_cache[target_file]:
                        errors.append(f"{md_file}:{idx}: missing anchor #{anchor} in {target_file.name}")
    return errors


def get_changed_files(repo_root: Path, base_ref: str) -> list[str]:
    """Return changed file paths from git diff against base_ref plus untracked files."""
    changed: set[str] = set()
    for cmd in (
        ["git", "-C", str(repo_root), "diff", "--name-only", base_ref],
        ["git", "-C", str(repo_root), "diff", "--name-only", "--cached"],
        ["git", "-C", str(repo_root), "ls-files", "--others", "--exclude-standard"],
    ):
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if proc.returncode == 0:
            for line in proc.stdout.splitlines():
                line = line.strip()
                if line:
                    changed.add(line)
    return sorted(changed)


def find_impacted_records(md_files: list[Path], changed_files: list[str]) -> list[str]:
    """Match changed file tokens against `适用:` / `重评:` lines."""
    if not changed_files:
        return []

    tokens: set[str] = set()
    for path_str in changed_files:
        p = Path(path_str)
        for part in p.parts:
            stem = Path(part).stem.lower()
            if len(stem) >= 3:
                tokens.add(stem)
        if p.name in {"package.json", "pyproject.toml", "Cargo.toml", "go.mod"}:
            tokens.update({"dep", "依赖", "upgrade", "升级", p.name.lower()})

    hits: list[str] = []
    for md_file in md_files:
        content = md_file.read_text(encoding="utf-8", errors="replace")
        for idx, line in enumerate(content.splitlines(), start=1):
            if not ASSERTION_RE.search(line):
                continue
            low = line.lower()
            matched = sorted(t for t in tokens if t in low)
            if matched:
                hits.append(f"{md_file}:{idx} [{', '.join(matched)}]: {line.strip()}")
    return hits


def main() -> int:
    parser = argparse.ArgumentParser(description="Living Context deterministic check helper.")
    parser.add_argument("paths", nargs="*", help="Markdown files or directories to scan (default: docs/ or .)")
    parser.add_argument("--git-base", default="HEAD", help="Git ref to diff against (default: HEAD)")
    parser.add_argument("--no-git", action="store_true", help="Skip git diff impact matching")
    args = parser.parse_args()

    if args.paths:
        roots = [Path(p) for p in args.paths]
        missing = [str(p) for p in roots if not p.exists()]
        if missing:
            print(f"Error: path(s) not found: {', '.join(missing)}", file=sys.stderr)
            return 1
    elif Path("docs").is_dir():
        roots = [Path("docs")]
    else:
        roots = [Path(".")]

    md_files = iter_markdown_files(roots)
    if not md_files:
        print("No markdown files found in target paths.")
        return 0

    link_errors = check_links(md_files)
    print(f"Checked {len(md_files)} markdown file(s): {len(link_errors)} link/anchor issue(s).")
    for err in link_errors:
        print(f"  [LINK] {err}")

    if not args.no_git:
        changed = get_changed_files(Path.cwd(), args.git_base)
        impacts = find_impacted_records(md_files, changed)
        print(f"Git impact check ({len(changed)} changed file(s)): {len(impacts)} record(s) matched.")
        for hit in impacts:
            print(f"  [RECHECK] {hit}")

    return 1 if link_errors else 0


if __name__ == "__main__":
    sys.exit(main())
