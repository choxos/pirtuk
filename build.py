"""Build the Pirtuk catalog and publish only explicitly cleared OCR."""
import argparse
import csv
import hashlib
import html
import json
import re
import shutil
import struct
import tempfile
import zlib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
ASSETS = (
    "app.js", "reader.js", "storage.js", "search.js", "epub.js", "theme.js",
    "style.css", "manifest.webmanifest", "vazirmatn.woff2", "OFL.txt",
)
SOURCE = {
    "LICENSE", "README.md", "build.py", "rights.tsv", "tests/test_build.py",
    "web/index.html", "web/sw.js", "web/guide.json",
    *(f"web/{name}" for name in ASSETS),
}
FIELDS = ["id", "basis", "evidence", "author", "year"]
BOOK_ID = re.compile(r"[0-9]{15,24}")
PAGE = re.compile(r"(?m)^\s*===\s*page\s+(\d+)\s*===\s*$")
BATCH = 36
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


def read_rights(path, local_test=False):
    rights = {}
    bases = {"public-domain", "permission", "open-license"}
    if local_test:
        bases.add("local-test")
    with path.open(encoding="utf-8-sig", newline="") as handle:
        rows = csv.DictReader(handle, delimiter="\t")
        if rows.fieldnames != FIELDS:
            raise ValueError("Unexpected rights header")
        for row in rows:
            if set(row) != set(FIELDS) or any(not row[key] or not row[key].strip() for key in FIELDS):
                raise ValueError("Every rights row needs five fields")
            ident = row["id"]
            if not BOOK_ID.fullmatch(ident) or ident in rights or row["basis"] not in bases:
                raise ValueError(f"Invalid or duplicate rights row: {ident}")
            if not re.fullmatch(r"[0-9]{4}|unknown", row["year"]):
                raise ValueError(f"Invalid year for {ident}")
            if row["basis"] != "local-test":
                evidence = urlsplit(row["evidence"])
                if evidence.scheme != "https" or not evidence.hostname or evidence.username:
                    raise ValueError(f"Use a public HTTPS evidence URL for {ident}")
            rights[ident] = row
    return rights


def parse_ocr(text):
    sections = []
    parts = PAGE.split(text.lstrip("\ufeff").replace("\r\n", "\n"))
    if len(parts) == 1 or parts[0].strip():
        raise ValueError("OCR must begin with a numbered page marker")
    previous = 0
    for number, body in zip(parts[1::2], parts[2::2]):
        page = int(number)
        if page <= previous:
            raise ValueError("OCR page numbers must increase")
        previous = page
        paragraphs = [
            " ".join(line.strip() for line in block.splitlines() if line.strip())
            for block in re.split(r"\n[ \t]*\n+", body.strip())
        ]
        sections.append({"anchor": f"page-{page}", "page": page, "paragraphs": list(filter(None, paragraphs))})
    if not any(section["paragraphs"] for section in sections):
        raise ValueError("OCR has no readable text")
    return sections


def select_ocr(root, rights):
    matches = {}
    for path in root.glob("*/*/*.txt"):
        suffix = re.search(r"\[([0-9]+)\]\.txt$", path.name)
        if suffix and suffix[1] in rights:
            if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
                raise ValueError("OCR source escapes its input directory")
            matches.setdefault(suffix[1], []).append(path)
    for ident in rights:
        files = matches.get(ident, [])
        if not files:
            raise ValueError(f"No OCR found for cleared book {ident}")
        versions = {path.read_text(encoding="utf-8-sig") for path in files}
        if len(versions) != 1:
            raise ValueError(f"Conflicting OCR copies for {ident}")
        yield ident, parse_ocr(versions.pop())


def catalog(paths):
    books = {}
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as handle:
            rows = csv.DictReader(handle, delimiter="\t")
            if rows.fieldnames != ["id", "folder", "category", "title", "also_in", "url"]:
                raise ValueError("Unexpected catalog header")
            for row in rows:
                ident, title, category, link = (row[key].strip() for key in ("id", "title", "folder", "url"))
                url = urlsplit(link)
                if (not BOOK_ID.fullmatch(ident) or not title or url.scheme != "https"
                        or url.netloc not in {"www.kurdipedia.org", "kurdipedia.org"}
                        or url.path.lower() != "/default.aspx" or parse_qs(url.query).get("q") != [ident]):
                    raise ValueError(f"Invalid catalog entry: {ident}")
                tags = [category, *filter(None, re.split(r"[,;|\s]+", row["also_in"].strip()))]
                if not set(tags) <= CATEGORIES.keys():
                    raise ValueError(f"Unknown category on {ident}: {tags}")
                book = books.setdefault(ident, {"id": ident, "title": title, "tags": [], "link": link})
                book["tags"] = list(dict.fromkeys([*book["tags"], *tags]))
    return sorted(books.values(), key=lambda book: book["id"], reverse=True)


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


def check_output(output, rights):
    if not output.exists():
        return
    if output.is_symlink() or not output.is_dir():
        raise ValueError("Output must be a regular directory")
    marker = output / ".pirtuk-build"
    if not any(output.iterdir()):
        return
    if marker.is_symlink() or not marker.is_file() or marker.read_text().strip() != digest(output):
        raise ValueError("Output contains unverified files. Inspect the output before rebuilding.")
    for path in (output / "text").glob("*"):
        if path.name != "guide.json" and (path.suffix != ".json" or path.stem not in rights):
            raise ValueError(f"Output contains text without current rights: {path.name}")


def check_source(root, output, rights):
    for entry in root.iterdir():
        if entry == root / ".git":
            continue
        if entry == root / "docs":
            check_output(entry, rights)
            continue
        if entry.is_symlink():
            raise ValueError(f"Unexpected link in source: {entry.name}")
        files = (entry,) if entry.is_file() else tree_files(entry)
        for path in files:
            name = path.relative_to(root).as_posix()
            if name not in SOURCE:
                raise ValueError(f"Unexpected source file: {name}")
    if output != root / "docs":
        check_output(output, rights)


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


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


def build(manifests, output, rights_path, ocr_root=None, local_test=False):
    if output.is_symlink() or output.parent.resolve() != output.absolute().parent:
        raise ValueError("Use an output path without symlinks")
    output = output.resolve()
    if output != ROOT / "docs" and output.is_relative_to(ROOT):
        raise ValueError("Use docs or an output directory outside the repository")
    if local_test and output.is_relative_to(ROOT):
        raise ValueError("Local tests must build outside the repository")
    if rights_path.resolve() != ROOT / "rights.tsv" and not local_test:
        raise ValueError("Public builds must use the repository rights table")
    if ocr_root and ocr_root.resolve().is_relative_to(ROOT):
        raise ValueError("Keep OCR outside the repository")
    rights = read_rights(rights_path, local_test)
    check_source(ROOT, ROOT / "docs" if local_test else output, read_rights(ROOT / "rights.tsv"))
    if local_test:
        check_output(output, rights)
    books = catalog(manifests)
    guide = json.loads((ROOT / "web/guide.json").read_text())
    if not rights.keys() <= {book["id"] for book in books}:
        raise ValueError("Rights table contains an ID absent from the catalog")
    if rights and not ocr_root:
        raise ValueError("Supply the OCR directory for cleared books")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".pirtuk-", dir=output.parent) as temporary:
        stage = Path(temporary) / "site"
        stage.mkdir()
        for name in ASSETS:
            shutil.copyfile(ROOT / "web" / name, stage / name)
        for size in (192, 512):
            write_icon(stage / f"icon-{size}.png", size)
        write_icon(stage / "maskable-512.png", 512, True)
        write_json(stage / "text/guide.json", guide["sections"])
        if rights:
            for ident, sections in select_ocr(ocr_root, rights):
                write_json(stage / f"text/{ident}.json", sections)
        for book in books:
            if book["id"] in rights:
                row = rights[book["id"]]
                book.update(read=True, author=row["author"], year=row["year"])
        guide_book = guide["book"]
        all_books = [guide_book, *books]
        shelves = []
        lists = {"all": all_books, "newest": books}
        for key, label in CATEGORIES.items():
            items = [book for book in all_books if key in book["tags"]]
            if items:
                shelves.append({"id": key, "label": label, "count": len(items), "books": items[:6]})
                lists[key] = items
        write_json(stage / "data/home.json", {
            "count": len(all_books), "guide": guide_book, "newest": books[:8], "shelves": shelves,
        })
        write_json(stage / "data/search.json", all_books)
        for key, items in lists.items():
            for index in range(0, len(items), BATCH):
                write_json(stage / f"data/list/{key}/{index // BATCH + 1}.json", items[index:index + BATCH])
        template = (ROOT / "web/index.html").read_text()
        if local_test:
            template = template.replace("<head>", '<head>\n  <meta name="robots" content="noindex,nofollow">')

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
        sw = (ROOT / "web/sw.js").read_text().replace("{{VERSION}}", version)
        (stage / "sw.js").write_text(sw)
        (stage / ".pirtuk-build").write_text(digest(stage) + "\n")
        previous = Path(temporary) / "previous"
        if output.exists():
            output.rename(previous)
        try:
            stage.rename(output)
        except OSError:
            if previous.exists():
                previous.rename(output)
            raise
    return len(books)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifests", type=Path, nargs=2)
    parser.add_argument("--ocr-root", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "docs")
    parser.add_argument("--rights", type=Path, default=ROOT / "rights.tsv")
    parser.add_argument("--local-test", action="store_true")
    args = parser.parse_args()
    try:
        count = build(args.manifests, args.output, args.rights, args.ocr_root, args.local_test)
    except (OSError, ValueError, TypeError, KeyError, csv.Error) as error:
        parser.exit(1, f"Build stopped: {error}\n")
    print(f"Built {count:,} catalog books and the original guide.")


if __name__ == "__main__":
    main()
