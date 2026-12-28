"""Write EPUB 3 books from the catalog and parsed transcription."""
import html
import re
import textwrap
import zipfile

EPUB_TYPE = "application/epub+zip"
NOTE = "دەقەکە بە ئامێر لەسەر وێنەی پەڕەکان نووسراوەتەوە و لەوانەیە هەڵەی تێدا بێت."
XHTML = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
DECLARATION = '<?xml version="1.0" encoding="utf-8"?>\n'
STYLE = """body{font-family:sans-serif;line-height:1.8;margin:5%;overflow-wrap:anywhere}
section{break-before:page}aside{padding:.7em;border:1px solid}
table{border-collapse:collapse;max-width:100%}td,th{padding:.3em .5em;border:1px solid;text-align:start;vertical-align:top}
img{display:block;max-width:100%;max-height:90vh;margin:auto}
"""


def escape(value):
    return html.escape(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", value))


def digits(value):
    return str(value).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))


def xhtml(title, body):
    return (f'{DECLARATION}<html {XHTML} lang="ckb" xml:lang="ckb" dir="rtl">'
            f'<head><title>{escape(title)}</title><link rel="stylesheet" href="style.css" /></head>'
            f'<body>{body}</body></html>')


def block_markup(block):
    if isinstance(block, str):
        return f"<p>{escape(block)}</p>"
    rows = []
    for index, cells in enumerate(block["rows"]):
        header = index == 0 and block["header"]
        tag = "th" if header else "td"
        scope = ' scope="col"' if header else ""
        rows.append("<tr>" + "".join(f"<{tag}{scope}>{escape(cell)}</{tag}>" for cell in cells) + "</tr>")
    head = ""
    if block["header"]:
        head = "<thead>" + rows.pop(0) + "</thead>"
    body = "<tbody>" + "".join(rows) + "</tbody>" if rows else ""
    return f"<table>{head}{body}</table>"


def cover_svg(book):
    palette = ("#234d45", "#354965", "#754433", "#64537d", "#483c52")
    color = palette[sum(map(ord, book["id"])) % len(palette)]
    title = book["title"]
    lines = textwrap.wrap(title, width=22, break_long_words=True)
    credits = ["، ".join(book.get(field, ())) for field in ("authors", "translators", "editors")]
    credits.extend(book.get(field, "") for field in ("publisher", "year"))
    credits = [value for value in credits if value]
    limit = 6 if credits else 7
    if len(lines) > limit:
        lines = [*lines[:limit - 1], lines[limit - 1].rstrip() + "…"]
    text = "".join(f'<text x="470" y="{175 + index * 64}">{escape(line)}</text>'
                   for index, line in enumerate(lines))
    byline = "".join(f'<text x="470" y="{548 + index * 25}" font-size="19">'
                     f'{escape(textwrap.shorten(value, width=41, placeholder="…"))}</text>'
                     for index, value in enumerate(credits))
    return f'''{DECLARATION}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 790" xml:lang="ckb">
<title>{escape(title)}</title>
<rect width="540" height="790" fill="{color}"/>
<path d="M500 0v790M44 94h436M44 683h436" fill="none" stroke="#d5e7b5" stroke-opacity=".65" stroke-width="2"/>
<circle cx="74" cy="746" r="208" fill="none" stroke="#d5e7b5" stroke-opacity=".24"/>
<circle cx="74" cy="746" r="240" fill="none" stroke="#d5e7b5" stroke-opacity=".24"/>
<g fill="#fffdf2" font-family="sans-serif" font-size="33" font-weight="bold" direction="rtl" unicode-bidi="embed" text-anchor="start">
{text}{byline}<text x="470" y="739">پەرتووک</text></g>
</svg>'''


def write_epub(path, book, sections, *, transcription=False):
    title = book["title"]
    page_list = []
    toc = []
    chapters = []
    for index, section in enumerate(sections, 1):
        anchor = escape(section["anchor"])
        number = section.get("page")
        label = section.get("title") or "پەڕەی " + digits(number or index)
        toc.append(f'<li><a href="book.xhtml#{anchor}">{escape(label)}</a></li>')
        marker = ""
        if number is not None:
            mark = f"break-{anchor}"
            page = digits(number)
            marker = (f'<span id="{mark}" epub:type="pagebreak" role="doc-pagebreak" '
                      f'title="{page}" aria-label="{page}"></span>')
            page_list.append(f'<li><a href="book.xhtml#{mark}">{page}</a></li>')
        body = "".join(block_markup(block) for block in section["paragraphs"])
        chapters.append(f'<section id="{anchor}">{marker}<h2>{escape(label)}</h2>{body}</section>')
    note = f"<aside><p>{NOTE}</p></aside>" if transcription else ""
    content = xhtml(title, note + "".join(chapters))
    nav = f'<nav epub:type="toc" id="toc"><h1>پێڕست</h1><ol>{"".join(toc)}</ol></nav>'
    if page_list:
        nav += f'<nav epub:type="page-list" aria-label="پەڕەکان"><ol>{"".join(page_list)}</ol></nav>'
    nav += ('<nav epub:type="landmarks" aria-label="بەشەکان"><ol>'
            '<li><a epub:type="cover" href="cover.xhtml">بەرگ</a></li>'
            '<li><a epub:type="bodymatter" href="book.xhtml">دەقی کتێب</a></li></ol></nav>')
    metadata = []
    people = (
        ("creator", "aut", book.get("authors") or ([book["author"]] if book.get("author") else [])),
        ("contributor", "trl", book.get("translators", [])),
        ("contributor", "edt", book.get("editors", [])),
    )
    index = 0
    for tag, role, values in people:
        for value in values:
            index += 1
            metadata.append(f'<dc:{tag} id="credit-{index}">{escape(value)}</dc:{tag}>'
                            f'<meta refines="#credit-{index}" property="role" scheme="marc:relators">{role}</meta>')
    for field, tag in (("publisher", "publisher"), ("year", "date")):
        if (value := book.get(field)) and value != "unknown":
            metadata.append(f"<dc:{tag}>{escape(value)}</dc:{tag}>")
    if transcription:
        metadata.append(f"<dc:description>{NOTE}</dc:description>")
    package = f'''{DECLARATION}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="ckb" dir="rtl">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:pirtuk:book:{book["id"]}</dc:identifier>
<dc:title>{escape(title)}</dc:title><dc:language>ckb</dc:language>
<meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>{"".join(metadata)}
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml" />
<item id="content" href="book.xhtml" media-type="application/xhtml+xml" />
<item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml" />
<item id="cover-art" href="cover.svg" properties="cover-image" media-type="image/svg+xml" />
<item id="style" href="style.css" media-type="text/css" />
</manifest>
<spine page-progression-direction="rtl">
<itemref idref="cover-page" linear="no" /><itemref idref="content" />
</spine></package>'''
    entries = {
        "META-INF/container.xml": (DECLARATION
            + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
              '<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" />'
              '</rootfiles></container>'),
        "EPUB/book.xhtml": content,
        "EPUB/cover.svg": cover_svg(book),
        "EPUB/cover.xhtml": xhtml(title, f'<section epub:type="cover"><img src="cover.svg" alt="{escape(title)}" /></section>'),
        "EPUB/nav.xhtml": xhtml(title, nav),
        "EPUB/package.opf": package,
        "EPUB/style.css": STYLE,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        def add(name, text, method):
            info = zipfile.ZipInfo(name, date_time=(2000, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, text.encode(), compress_type=method, compresslevel=6)

        add("mimetype", EPUB_TYPE, zipfile.ZIP_STORED)
        for name, text in sorted(entries.items()):
            add(name, text, zipfile.ZIP_DEFLATED)
    return path.stat().st_size
