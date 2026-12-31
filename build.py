"""Build the Pirtuk catalog and publish finished OCR with permission."""
import argparse
import csv
from datetime import date
import hashlib
import html
import json
import re
import shutil
import struct
import sys
import tempfile
import zlib
from pathlib import Path
from credits import book_credits, split_pages
from letters import fix_page, read_words
from make_epub import write_epub
from stamps import clean_page, reviewed_stamps

ROOT = Path(__file__).resolve().parent
ASSETS = (
    "app.js", "reader.js", "storage.js", "search.js", "epub.js", "theme.js",
    "style.css", "manifest.webmanifest", "vazirmatn.woff2", "OFL.txt",
)
SOURCE = {
    "LICENSE", "README.md", "build.py", "make_epub.py", "rights.tsv", "blocked.tsv", "tests/test_build.py", "tests/test_credits.py",
    "credits.py", "credits.tsv", "credits-overrides.tsv", "stamps.py", "stamps.tsv", "letters.py", "letters.txt",
    "web/index.html", "web/404.html", "web/sw.js", "web/guide.json",
    *(f"web/{name}" for name in ASSETS),
}
FIELDS = ["id", "basis", "evidence", "author", "year"]
BOOK_ID = re.compile(r"[0-9]{15,24}")
MAX_SITE_BYTES = 900_000_000
OLD_NAME = "kurdi" + "pedia"
LEGACY_REFERENCE = re.compile(
    rf"(?:https?://)?(?:[\w-]+\.)?{OLD_NAME}\.[a-z]+[^\s<>]*|{OLD_NAME}|کوردی" + r"پ[ێی]دیا[ی]?",
    re.IGNORECASE,
)
CATEGORIES = {
    "science": "زانست", "development": "گەشەپێدان", "education": "پەروەردە",
    "art": "هونەر", "medicine-health": "پزیشکی و تەندروستی", "law": "یاسا",
    "economics": "ئابووری", "geography": "جوگرافیا", "curricula": "بەرنامەی خوێندن",
    "computers": "کۆمپیوتەر", "statistics": "ئامار", "music": "مۆسیقا",
    "programs": "بەرنامەکان", "environment": "ژینگە", "sports": "وەرزش",
    "agriculture": "کشتوکاڵ", "administration": "کارگێڕی", "finance": "دارایی",
    "food": "خۆراک", "accounting": "ژمێریاری", "tourism": "گەشتوگوزار",
    "history": "مێژوو", "politics-geopolitics": "سیاسەت، جیۆپۆلیتیک و پەیوەندییە نێودەوڵەتییەکان",
    "kurdish-question": "دۆزی کورد", "anfal-halabja-shingal-genocide": "ئەنفال، هەڵەبجە، شنگال و کۆمەڵکوژی",
    "documentary": "بەڵگەنامەکان", "terrorism": "تیرۆر", "human-rights": "مافی مرۆڤ",
    "political-criticism": "ڕەخنەی سیاسی", "military": "سەربازی", "chronology": "ڕیزبەندیی ڕووداوەکان",
    "religious-communities-history": "مێژوو و شوێنەواری پێکهاتە ئایینییەکانی کوردستان", "migrants": "کۆچبەران",
    "guide": "ڕێنما",
}


def read_rows(path, fields):
    with path.open(encoding="utf-8-sig", newline="") as handle:
        rows = csv.DictReader(handle, delimiter="\t")
        if rows.fieldnames != fields:
            raise ValueError(f"Unexpected header in {path.name}")
        seen = set()
        for row in rows:
            if set(row) != set(fields) or None in row.values():
                raise ValueError(f"Unexpected columns in {path.name}, line {rows.line_num}")
            row = {key: value.strip() for key, value in row.items()}
            ident = row["id"]
            if not BOOK_ID.fullmatch(ident) or ident in seen:
                raise ValueError(f"Invalid or duplicate ID in {path.name}, line {rows.line_num}")
            seen.add(ident)
            yield ident, row


def read_rights(path):
    if not path.exists():
        return {}
    details = dict(read_rows(path, FIELDS))
    for ident, row in details.items():
        if row["year"] and not re.fullmatch(r"[0-9]{4}|unknown", row["year"]):
            raise ValueError(f"Invalid year for {ident}")
    return details


def read_blocked(path):
    blocked = set()
    for ident, row in read_rows(path, ["id", "reason", "date"]):
        if not row["reason"] or date.fromisoformat(row["date"]).isoformat() != row["date"]:
            raise ValueError(f"Supply a reason and YYYY-MM-DD date for {ident}")
        blocked.add(ident)
    return blocked


def clean_markup(line):
    line = LEGACY_REFERENCE.sub("", line).strip()
    if re.match(r"^#{1,6}[ \t]+(?=\S)", line):
        line = re.sub(r"^#{1,6}[ \t]+|(?<=\S)[ \t]+#{1,6}$", "", line)
    return re.sub(r"(?<!\*)\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*(?!\*)", r"\1", line)


def table_row(line):
    tabbed = "\t" in line.strip()
    if tabbed:
        cells = line.strip(" ").split("\t")
    elif "|" in line:
        cells = line.strip().removeprefix("|").removesuffix("|").split("|")
    else:
        return None
    if len(cells) < 2:
        return None
    return ("tab" if tabbed else "pipe", [clean_markup(cell) for cell in cells])


def parse_blocks(body):
    blocks = []
    paragraph = []
    table = None
    style = None
    lines = body.splitlines()
    candidates = [table_row(line) for line in lines]

    def flush():
        if paragraph:
            blocks.append(" ".join(paragraph))
            paragraph.clear()

    for index, (line, row) in enumerate(zip(lines, candidates)):
        line = line.strip()
        adjacent = candidates[index + 1] if index + 1 < len(lines) else None
        if row and (row[0] == "tab" or line.startswith("|") or line.endswith("|")
                    or len(row[1]) > 2 or style == row[0] or adjacent and adjacent[0] == row[0]):
            flush()
            kind, cells = row
            separator = kind == "pipe" and all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells)
            if separator:
                if table and len(table["rows"]) == 1:
                    table["header"] = True
                continue
            if style != kind:
                table = {"rows": [], "header": False}
                blocks.append(table)
                style = kind
            table["rows"].append(cells)
        else:
            table = style = None
            if not line or re.fullmatch(r"([-*_])(?:\s*\1){2,}", line):
                flush()
            elif cleaned := clean_markup(line):
                paragraph.append(cleaned)
    flush()
    return blocks


def parse_ocr(text, stamps=None, record=None):
    sections = []
    words = read_words()
    for page, body in split_pages(text).items():
        if stamps is not None:
            body = clean_page(body, stamps, lambda label, line, fragment: record(page, label, line, fragment))
        sections.append({"anchor": f"page-{page}", "page": page, "paragraphs": parse_blocks(fix_page(body, words))})
    if not any(section["paragraphs"] for section in sections):
        raise ValueError("OCR has no readable text")
    return sections


def select_ocr(root, catalog_ids, blocked, report, *, stamps=None, removal=None):
    if not root.is_dir():
        raise ValueError("OCR input directory is unavailable")
    root = root.resolve()
    matches = {}
    for path in sorted(root.glob("*/*/*.txt")):
        relative = path.relative_to(root)
        if ".ocr-cache" in relative.parts:
            continue
        suffix = re.search(r"\[([0-9]+)\]\.txt$", path.name)
        if not suffix:
            report(relative, "missing book ID")
        elif suffix[1] in blocked:
            report(relative, "blocked")
        elif suffix[1] not in catalog_ids:
            report(relative, "ID absent from manifest")
        else:
            matches.setdefault(suffix[1], []).append(path)
    for ident, paths in matches.items():
        valid = []
        for path in paths:
            try:
                if path.is_symlink() or not path.resolve().is_relative_to(root):
                    raise ValueError("input escapes the OCR directory")
                start = path.stat()
                events = []
                sections = parse_ocr(path.read_text(encoding="utf-8-sig"), stamps,
                                     lambda *event: events.append(event))
                end = path.stat()
                if (start.st_size, start.st_mtime_ns, start.st_ino) != (end.st_size, end.st_mtime_ns, end.st_ino):
                    raise ValueError("file changed during build")
                valid.append((path, sections, events))
            except (UnicodeError, ValueError, OSError) as error:
                reason = error.strerror if isinstance(error, OSError) else str(error)
                report(path.relative_to(root), reason)
        if valid and all(sections == valid[0][1] for _, sections, _ in valid):
            if removal:
                for event in valid[0][2]:
                    removal(ident, *event)
            yield ident, valid[0][1]
        else:
            for path, _, _ in valid:
                report(path.relative_to(root), "conflicting finished OCR copies")


def catalog(paths):
    books = {}
    labels = dict(CATEGORIES)
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as handle:
            rows = csv.DictReader(handle, delimiter="\t")
            if rows.fieldnames != ["id", "folder", "category", "title", "also_in", "url"]:
                raise ValueError("Unexpected catalog header")
            for row in rows:
                ident, title, category = (row[key].strip() for key in ("id", "title", "folder"))
                if not BOOK_ID.fullmatch(ident) or not title:
                    raise ValueError(f"Invalid catalog entry: {ident}")
                title = LEGACY_REFERENCE.sub("", title).strip() or "کتێب"
                tags = [category, *filter(None, re.split(r"[,;|\s]+", row["also_in"].strip()))]
                if not all(re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", tag) for tag in tags):
                    raise ValueError(f"Invalid category on {ident}")
                if category in {"guide", "all", "newest", "readable"}:
                    raise ValueError(f"Reserved category on {ident}")
                if row["category"].strip():
                    labels.setdefault(category, LEGACY_REFERENCE.sub("", row["category"]).strip())
                book = books.setdefault(ident, {"id": ident, "title": title, "tags": []})
                book["tags"] = list(dict.fromkeys([*book["tags"], *tags]))
    if missing := {tag for book in books.values() for tag in book["tags"]} - labels.keys():
        raise ValueError(f"Missing category labels: {', '.join(sorted(missing))}")
    return sorted(books.values(), key=lambda book: book["id"], reverse=True), labels


def held_pdfs(manifests):
    latest = {}
    for path in dict.fromkeys(manifest.with_name("state.tsv") for manifest in manifests):
        if not path.exists():
            continue
        current = {}
        with path.open(encoding="utf-8-sig", newline="") as handle:
            for index, row in enumerate(csv.reader(handle, delimiter="\t"), 1):
                if not row or (index == 1 and row == ["id", "status", "detail", "time"]):
                    continue
                if len(row) != 4 or not BOOK_ID.fullmatch(row[0]):
                    raise ValueError(f"Invalid state row {index} in {path.name}")
                ident, status, _, time = row
                current[ident] = (time.strip(), status.strip())
        for ident, item in current.items():
            if ident not in latest or item[0] >= latest[ident][0]:
                latest[ident] = item
    return {ident for ident, (_, status) in latest.items() if status == "OK"}


def tree_files(root):
    for item in sorted(root.rglob("*")):
        if item.is_symlink() or not (item.is_file() or item.is_dir()):
            raise ValueError(f"Unexpected entry: {item.relative_to(root)}")
        if item.is_file():
            yield item


def digest(root):
    signature = hashlib.sha256()
    for path in tree_files(root):
        name = path.relative_to(root).as_posix()
        if name != ".pirtuk-build":
            signature.update(name.encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return signature.hexdigest()


def check_output(output):
    if not output.exists():
        return
    if output.is_symlink() or not output.is_dir():
        raise ValueError("Output must be a regular directory")
    marker = output / ".pirtuk-build"
    if not any(output.iterdir()):
        return
    if marker.is_symlink() or not marker.is_file() or marker.read_text().strip() != digest(output):
        raise ValueError("Output contains unverified files. Inspect the output before rebuilding.")


def check_source(root, output):
    for entry in root.iterdir():
        if entry == root / ".git":
            continue
        if entry == root / "docs":
            check_output(entry)
            continue
        if entry.is_symlink():
            raise ValueError(f"Unexpected link in source: {entry.name}")
        files = (entry,) if entry.is_file() else tree_files(entry)
        for path in files:
            name = path.relative_to(root).as_posix()
            if name not in SOURCE:
                raise ValueError(f"Unexpected source file: {name}")
    if output != root / "docs":
        check_output(output)


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def write_rows(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    body = ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)
    path.write_text("[\n" + body + "\n]\n", encoding="utf-8")


def write_list(folder, books):
    shards = []
    chunk = []
    for index, book in enumerate(books, start=1):
        chunk.append(book)
        # Bound shard size and use book IDs to keep most boundaries stable after an insertion.
        if zlib.crc32(book["id"].encode()) % 32 == 0 or len(chunk) == 72 or index == len(books):
            ident = book["id"]
            write_rows(folder / f"{ident}.json", chunk)
            shards.append([ident, len(chunk)])
            chunk = []
    write_json(folder / "pages.json", shards)


def write_icon(path, size, maskable=False):
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    pixels = bytearray()
    for y in range(size):
        pixels.append(0)
        for x in range(size):
            xx, yy = (x + 0.5) / size, (y + 0.5) / size
            radius = 0.16
            corner = (max(radius - xx, 0, xx - 1 + radius) ** 2
                      + max(radius - yy, 0, yy - 1 + radius) ** 2)
            spine = abs(xx - 0.5)
            top = 0.37 - spine * 0.30
            page = 0.024 < spine < 0.25 and top < yy < top + 0.29
            ink = page and not (top + 0.16 < yy < top + 0.182 and 0.068 < spine < 0.20)
            color = (227, 250, 239, 255) if ink else (22, 65, 55, 255)
            pixels.extend(color if maskable or corner < radius ** 2 else (0, 0, 0, 0))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                     + chunk(b"IDAT", zlib.compress(pixels, 9)) + chunk(b"IEND", b""))


def build(manifests, output, ocr_root=None, *, project=ROOT, removal=None):
    if output.is_symlink() or output.parent.resolve() != output.absolute().parent:
        raise ValueError("Use an output path without symlinks")
    output = output.resolve()
    if output != project / "docs" and output.is_relative_to(project):
        raise ValueError("Use docs or an output directory outside the repository")
    if ocr_root and ocr_root.resolve().is_relative_to(project):
        raise ValueError("Keep OCR outside the repository")
    check_source(project, output)
    rights = read_rights(project / "rights.tsv")
    blocked = read_blocked(project / "blocked.tsv")
    credits = book_credits(project)
    stamps = reviewed_stamps(project / "stamps.tsv")
    books, categories = catalog(manifests)
    guide = json.loads((project / "web/guide.json").read_text())
    by_id = {book["id"]: book for book in books}
    held = held_pdfs(manifests)
    for book in books:
        book.update(credits.get(book["id"], {}))
        details = rights.get(book["id"], {})
        for field in ("author", "year"):
            if value := details.get(field):
                if value != "unknown" and (clean := LEGACY_REFERENCE.sub("", value).strip()):
                    book["authors" if field == "author" else field] = [clean] if field == "author" else clean
    skipped = 0

    def report(path, reason):
        nonlocal skipped
        skipped += 1
        print(f"Skipped {path}: {reason}", file=sys.stderr)

    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".pirtuk-", dir=output.parent) as temporary:
        stage = Path(temporary) / "site"
        stage.mkdir()
        for name in ASSETS:
            shutil.copyfile(project / "web" / name, stage / name)
        for size in (192, 512):
            write_icon(stage / f"icon-{size}.png", size)
        write_icon(stage / "maskable-512.png", 512, True)
        guide_book = guide["book"]
        epub_sizes = [write_epub(stage / "epub/guide.epub", guide_book, guide["sections"])]
        readable = set()
        if ocr_root:
            for ident, sections in select_ocr(ocr_root, by_id.keys(), blocked, report, stamps=stamps, removal=removal):
                size = write_epub(stage / f"epub/{ident}.epub", by_id[ident], sections, transcription=True)
                epub_sizes.append(size)
                readable.add(ident)
        omitted = len(books) - len(by_id.keys() & (held | readable))
        books = [book for book in books if book["id"] in held or book["id"] in readable]
        for book in books:
            if book["id"] in readable:
                book["read"] = True
            else:
                book["pending"] = True
        all_books = [guide_book, *books]
        ready = [book for book in books if book.get("read")]
        shelves = []
        lists = {"all": all_books, "newest": books, "readable": ready}
        for key, label in categories.items():
            items = [book for book in all_books if key in book["tags"]]
            if items:
                shelves.append({"id": key, "label": label, "count": len(items), "books": items[:6]})
                lists[key] = items
        ready_counts = {
            key: sum(bool(book.get("read")) for book in items)
            for key, items in lists.items()
        }
        write_json(stage / "data/home.json", {
            "count": len(all_books), "guide": guide_book, "newest": books[:8], "shelves": shelves,
            "ready": ready[:8], "readyCounts": ready_counts,
        })
        write_json(stage / "data/blocked.json", sorted(blocked))
        write_json(stage / "data/epubs.json", sorted(readable | {"guide"}))
        shutil.copyfile(project / "web/404.html", stage / "404.html")
        write_rows(stage / "data/search.json", all_books)
        for key, items in lists.items():
            variants = [(key, items)]
            if key != "readable":
                variants.append((key + "/readable", [book for book in items if book.get("read")]))
            for prefix, rows in variants:
                if rows:
                    write_list(stage / f"data/list/{prefix}", rows)
        template = (project / "web/index.html").read_text()

        def document(title, metadata):
            values = {"TITLE": html.escape(title), "BOOK": metadata}
            return re.sub(r"\{\{(TITLE|BOOK)\}\}", lambda match: values[match[1]], template)

        (stage / "index.html").write_text(document("پەرتووک", "null"))
        for book in all_books:
            folder = stage / "book" / book["id"]
            folder.mkdir(parents=True)
            metadata = json.dumps(book, ensure_ascii=False).replace("<", "\\u003c")
            (folder / "index.html").write_text(document(book["title"] + " | پەرتووک", metadata))
        (stage / ".nojekyll").touch()
        version = digest(stage)[:16]
        sw = (project / "web/sw.js").read_text().replace("{{VERSION}}", version)
        (stage / "sw.js").write_text(sw)
        fingerprint = digest(stage)
        (stage / ".pirtuk-build").write_text(fingerprint + "\n")
        total = sum(path.stat().st_size for path in tree_files(stage))
        if total > MAX_SITE_BYTES:
            raise ValueError(f"Site size {total:,} bytes exceeds the {MAX_SITE_BYTES:,} byte limit")
        previous = Path(temporary) / "previous"
        if output.exists():
            output.rename(previous)
        try:
            stage.rename(output)
        except OSError:
            if previous.exists():
                previous.rename(output)
            raise
    return len(readable), len(books) - len(readable), omitted, epub_sizes, total, skipped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifests", type=Path, nargs="+")
    parser.add_argument("--ocr-root", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "docs")
    parser.add_argument("--cleaning-report", type=Path)
    args = parser.parse_args()
    try:
        events = []
        report_path = args.cleaning_report.resolve() if args.cleaning_report else None
        if report_path and (report_path.is_relative_to(ROOT) or report_path.is_relative_to(args.output.resolve())
                            or args.ocr_root and report_path.is_relative_to(args.ocr_root.resolve())):
            raise ValueError("Keep the cleaning report outside the site, source and OCR directories")
        def removal(ident, page, label, line, fragment):
            events.append((ident, page, label, line, fragment))
        readable, pending, omitted, sizes, total, skipped = build(
            args.manifests, args.output, args.ocr_root, removal=removal if report_path else None)
        if report_path:
            report_path.parent.mkdir(parents=True, exist_ok=True)
            with report_path.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
                writer.writerow(["id", "page", "kind", "original_line", "removed_fragment"])
                writer.writerows(events)
    except (OSError, ValueError, TypeError, KeyError, csv.Error) as error:
        parser.exit(1, f"Build stopped: {error}\n")
    print(f"Readable: {readable:,} books plus the guide. In preparation: {pending:,}. Left out: {omitted:,}.")
    print(f"EPUBs: {len(sizes):,} files, {sum(sizes):,} bytes total, {min(sizes):,} to {max(sizes):,} bytes each.")
    print(f"Site size: {total:,} bytes. Skipped OCR files: {skipped:,}.")


if __name__ == "__main__":
    main()
