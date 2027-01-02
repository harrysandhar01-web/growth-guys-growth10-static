#!/usr/bin/env python3
"""Remove only the confirmed unused development instrumentation on four GROWTH10 routes.

The original public browser capture establishes the exact complete script hash,
not a production-after or performance measurement. No network, HTML serialization,
archive traversal, app runtime rewrite, hydration rewrite, or other script cleanup.
"""

import argparse
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

CURRENT_ROUTES = ("index.html", "growth10/index.html", "how-we-verify/index.html", "about/index.html")
ORIGINAL_BLOCK_SHA256 = "7b9ea92134ff323e47826d7f1244a2e10c0857ee2e84939a020e7c7b99a191c3"
ORIGINAL_BLOCK_BYTES = 367152
INSTRUMENTATION_ID = "manus-runtime"
INSTRUMENTATION_GLOBALS = (b"__MANUS_HOST_DEV__", b"__MANUS", b"manus-runtime")


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


class CurrentScripts(HTMLParser):
    """Positions use a reversible Latin-1 mapping, including UTF-8, BOM and CRLF."""

    def __init__(self, raw):
        super().__init__(convert_charrefs=False)
        self.text = raw.decode("latin-1")
        self.line_starts = [0] + [m.end() for m in re.finditer("\n", self.text)]
        self.pending = None
        self.scripts = []
        self.stylesheets = []
        self.feed(self.text)
        self.close()
        if self.pending and any(k == "id" and v == INSTRUMENTATION_ID for k, v in self.pending[2]):
            raise ValueError("incomplete_instrumentation_script")

    def position(self):
        line, column = self.getpos()
        return self.line_starts[line - 1] + column

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            # HTMLParser tolerates an unmatched ID quote by swallowing body
            # bytes into the attribute. That is drift, never a clean source.
            if any(k == "id" and v and re.match(r'^manus-runtime[\"\'>]', v) for k, v in attrs):
                raise ValueError("malformed_instrumentation_id_attribute")
            self.pending = (self.position(), self.get_starttag_text(), attrs)
        elif tag == "link":
            if any(k == "rel" and "stylesheet" in (v or "").lower().split() for k, v in attrs):
                self.stylesheets.append(attrs)

    def handle_startendtag(self, tag, attrs):
        if tag == "script":
            if any(k == "id" and v == INSTRUMENTATION_ID for k, v in attrs):
                raise ValueError("self_closing_instrumentation_script")
            self.scripts.append((self.position(), self.position() + len(self.get_starttag_text()), attrs))
        elif tag == "link":
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag == "script" and self.pending:
            start, _, attrs = self.pending
            closing = re.match(r"</script\s*>", self.text[self.position():], re.IGNORECASE)
            if not closing:
                raise ValueError("invalid_script_closing_tag")
            self.scripts.append((start, self.position() + closing.end(), attrs))
            self.pending = None


def strip_instrumentation(raw):
    parsed = CurrentScripts(raw)
    matches = [(start, end, attrs) for start, end, attrs in parsed.scripts
               if any(k == "id" and v == INSTRUMENTATION_ID for k, v in attrs)]
    if not matches:
        return raw, 0
    if len(matches) != 1:
        raise ValueError("ambiguous_instrumentation_script_count")
    start, end, _ = matches[0]
    block = raw[start:end]
    if len(block) != ORIGINAL_BLOCK_BYTES or sha256(block) != ORIGINAL_BLOCK_SHA256:
        raise ValueError("instrumentation_original_hash_drift")
    return raw[:start] + raw[end:], 1


def real_file(public, relative):
    file = public / relative
    if file.resolve(strict=True) != file or not file.is_file():
        raise ValueError(f"not_a_real_local_file:{relative}")
    return file


def attribute(attrs, name):
    values = [value for key, value in attrs if key == name]
    if len(values) != 1 or not values[0]:
        raise ValueError(f"missing_or_ambiguous_asset_attribute:{name}")
    return values[0]


def local_asset(public, url):
    parts = urlsplit(url)
    # Font self-hosting may add a separate local stylesheet. Validate rooted
    # paths component-by-component rather than assuming one assets directory.
    if (parts.scheme or parts.netloc or parts.query or parts.fragment
            or not re.fullmatch(r"/[A-Za-z0-9._/-]+", url)
            or any(part in ("", ".", "..") for part in url[1:].split("/"))):
        raise ValueError(f"unsupported_current_local_asset:{url}")
    file = real_file(public, url[1:])
    return file, file.read_bytes()


def validate_assets(public, raw):
    """Validate each current page's real app and local CSS before ANY route write.

    Content-addressed current modules may advance through the existing projector;
    their fingerprint must match and they must remain hydration-backed and independent
    of the unused instrumentation globals. This never removes or changes an asset.
    """
    parsed = CurrentScripts(raw)
    modules = []
    assets = {}
    for _, _, attrs in parsed.scripts:
        sources = [v for k, v in attrs if k == "src"]
        if not sources:
            continue
        url = attribute(attrs, "src")
        if url.startswith("/"):
            file, data = local_asset(public, url)
            assets[url] = {"sha256": sha256(data), "bytes": len(data)}
        else:
            # This helper is not another analytics/external-script cleanup.
            continue
        if any(k == "type" and v == "module" for k, v in attrs):
            fingerprint = re.fullmatch(r"/assets/index-current-([a-f0-9]{16})\.js", url)
            if not fingerprint or sha256(data)[:16] != fingerprint[1]:
                raise ValueError("current_app_module_fingerprint_drift")
            if any(token in data for token in INSTRUMENTATION_GLOBALS):
                raise ValueError("current_app_depends_on_instrumentation")
            if b"__RQ_STATE__" not in data:
                raise ValueError("current_app_hydration_dependency_missing")
            modules.append(url)
    if len(modules) != 1:
        raise ValueError("exactly_one_current_app_module_required")
    hydration = [raw[start:end] for start, end, attrs in parsed.scripts
                 if not any(k == "id" and v == INSTRUMENTATION_ID for k, v in attrs)
                 and re.search(rb"window\.__RQ_STATE__\s*=", raw[start:end])]
    if len(hydration) != 1:
        raise ValueError("exactly_one_original_hydration_script_required")
    local_styles = 0
    for attrs in parsed.stylesheets:
        url = attribute(attrs, "href")
        if url.startswith("/"):
            file, data = local_asset(public, url)
            assets[url] = {"sha256": sha256(data), "bytes": len(data)}
            local_styles += 1
    if not local_styles:
        raise ValueError("current_local_stylesheet_required")
    return assets


def cleanup(public_dir, dry_run=False):
    public = Path(public_dir).absolute()
    if public.is_symlink() or not public.is_dir() or public.resolve(strict=True) != public:
        raise ValueError("public_must_be_real_directory_without_symlink_components")
    plans = []
    assets = {}
    # Read/validate all four routes AND their local JS/CSS assets before writes.
    # Any missing file, symlink, unexpected dependency, or block/hash drift refuses
    # the entire operation. An already-clean source remains an unchanged no-op.
    for relative in CURRENT_ROUTES:
        file = real_file(public, relative)
        before = file.read_bytes()
        after, removed = strip_instrumentation(before)
        assets.update(validate_assets(public, before))
        plans.append((file, before, after, removed))
    files = []
    for file, before, after, removed in plans:
        if removed and not dry_run:
            file.write_bytes(after)
        files.append({
            "path": file.relative_to(public).as_posix(),
            "status": ("would_change" if dry_run else "changed") if removed else "not_changed",
            "before_bytes": len(before), "after_bytes": len(after),
            "removed_bytes": len(before) - len(after), "removed_blocks": removed,
            "before_sha256": sha256(before), "after_sha256": sha256(after),
            "outside_block_sha256": sha256(after),
        })
    return {
        "site": "GROWTH10", "dry_run": dry_run,
        "scope": "exact_unused_development_instrumentation_only_not_performance_or_live_proof",
        "original_block_sha256": ORIGINAL_BLOCK_SHA256,
        "original_block_bytes": ORIGINAL_BLOCK_BYTES,
        "removed_blocks": sum(row[3] for row in plans),
        "removed_bytes": sum(len(row[1]) - len(row[2]) for row in plans),
        "retained_assets": dict(sorted(assets.items())), "files": files,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public-dir", type=Path, default=Path("public"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        receipt = cleanup(args.public_dir, args.dry_run)
    except (OSError, ValueError) as error:
        parser.exit(1, f"instrumentation cleanup refused: {error}\n")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
