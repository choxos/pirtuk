import json
import shutil
import tempfile
import unittest
from xml.etree import ElementTree
from zipfile import ZipFile, ZIP_STORED
from pathlib import Path
from unittest.mock import patch

from build import ROOT, build, check_output, check_source, digest, held_pdfs, parse_ocr, read_rights, select_ocr, write_list

from make_epub import NOTE, write_epub


HEADER = "id\tbasis\tevidence\tauthor\tyear\n"
BLOCK_HEADER = "id\treason\tdate\n"
ID = "20181124204847163162"
OTHER = "20181124204847163163"


class BuildTests(unittest.TestCase):
    def test_optional_rights_details_and_duplicate_detection(self):
        with tempfile.TemporaryDirectory() as folder:
            table = Path(folder) / "rights.tsv"
            self.assertEqual(read_rights(table), {})
            row = f"{ID}\tpermission\t\tExample Author\t\n"
            table.write_text(HEADER + row)
            self.assertEqual(read_rights(table)[ID]["evidence"], "")
            table.write_text(HEADER + row * 2)
            with self.assertRaisesRegex(ValueError, "duplicate"):
                read_rights(table)

    def test_ocr_skips_blocked_malformed_incomplete_and_unlisted_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            group = root / "group" / "category"
            group.mkdir(parents=True)
            cache = root / "group" / ".ocr-cache"
            cache.mkdir()
            book = "=== page 1 ===\nFirst page."
            (group / f"Ready [{ID}].txt").write_text(book)
            (cache / f"Conflicting cache [{ID}].txt").write_text(book + "\nOther.")
            (group / f"Blocked [{OTHER}].txt").write_text(book)
            (group / "Unlisted [12345678901234567890].txt").write_text(book)
            (group / "Bad [12345678901234567891].txt").write_bytes(b"\xff")
            (group / "Unfinished [12345678901234567892].txt.part").write_text(book)
            skipped = []
            result = dict(select_ocr(root, {ID, OTHER, "12345678901234567891"}, {OTHER},
                                     lambda path, reason: skipped.append((path.name, reason))))
            self.assertEqual(list(result), [ID])
            self.assertEqual(len(skipped), 3)
            self.assertEqual({name.split()[0] for name, _ in skipped}, {"Bad", "Blocked", "Unlisted"})

    def test_output_and_repository_reject_unexpected_material(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            output = root / "docs"
            output.mkdir()
            marker = output / ".pirtuk-build"
            marker.write_text(digest(output))
            check_output(output)
            (output / "planted.txt").write_text("Unexpected text.")
            with self.assertRaisesRegex(ValueError, "unverified"):
                check_output(output)
            (output / "planted.txt").unlink()
            (root / "scanned.pdf").touch()
            with self.assertRaisesRegex(ValueError, "Unexpected source file"):
                check_source(root, output)

    def test_parse_ocr_preserves_numbers_empty_pages_and_paragraphs(self):
        result = parse_ocr("\ufeff=== page 1 ===\r\nFirst line\r\ncontinues.\r\n\r\nSecond.\r\n"
                           "=== page 2 ===\r\n\r\n=== page 4 ===\r\nFourth.")
        self.assertEqual(result, [
            {"anchor": "page-1", "page": 1, "paragraphs": ["First line continues.", "Second."]},
            {"anchor": "page-2", "page": 2, "paragraphs": []},
            {"anchor": "page-4", "page": 4, "paragraphs": ["Fourth."]},
        ])
        for malformed in ("No page", "=== page 1 ===", "=== page 3 ===\na\n=== page 3 ===\nb",
                          "=== page 1 ===\nText\n=== page bad ===\nOther"):
            with self.assertRaises(ValueError):
                parse_ocr(malformed)

    def test_markup_and_tables(self):
        result = parse_ocr("=== page 1 ===\n# Heading ##\n**Bold** #1.\n---\n"
                           "| **Name** | Count |\n| :--- | ---: |\n| Wheat | 1 |\n"
                           "\nBarley\t2\nOat\t3\n\nA | B is prose.\nC#")
        self.assertEqual(result[0]["paragraphs"], [
            "Heading Bold #1.",
            {"rows": [["Name", "Count"], ["Wheat", "1"]], "header": True},
            {"rows": [["Barley", "2"], ["Oat", "3"]], "header": False},
            "A | B is prose. C#",
        ])

    def test_epub_structure_and_determinism(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            data = parse_ocr("=== page 1 ===\nکتێب & example\n\n| Topic | Count |\n| --- | --- |\n| Oat | 3 |"
                             "\n=== page 2 ===\n\n=== page 4 ===\nFourth.")
            book = {"id": ID, "title": "کتێب & example", "authors": ["Example Author", "Second Author"],
                    "translators": ["Example Translator"], "editors": ["Example Editor"],
                    "publisher": "Example Press", "year": "2001"}
            left, right = root / "a.epub", root / "b.epub"
            self.assertEqual(write_epub(left, book, data, transcription=True),
                             write_epub(right, book, data, transcription=True))
            self.assertEqual(left.read_bytes(), right.read_bytes())
            ns = {"epub": "http://www.idpf.org/2007/ops", "opf": "http://www.idpf.org/2007/opf",
                  "dc": "http://purl.org/dc/elements/1.1/", "x": "http://www.w3.org/1999/xhtml"}
            with ZipFile(left) as archive:
                entries = archive.namelist()
                self.assertEqual(entries, ["mimetype", *sorted(entries[1:])])
                self.assertEqual(archive.read("mimetype"), b"application/epub+zip")
                self.assertEqual(archive.getinfo("mimetype").compress_type, ZIP_STORED)
                self.assertTrue(all(item.date_time == (2000, 1, 1, 0, 0, 0) for item in archive.infolist()))
                package = ElementTree.fromstring(archive.read("EPUB/package.opf"))
                self.assertEqual(package.attrib["version"], "3.0")
                self.assertEqual(package.findtext(".//dc:language", namespaces=ns), "ckb")
                self.assertEqual(package.findtext(".//dc:creator", namespaces=ns), "Example Author")
                self.assertEqual([credit.text for credit in package.findall(".//dc:creator", ns)],
                                 ["Example Author", "Second Author"])
                self.assertEqual([credit.text for credit in package.findall(".//dc:contributor", ns)],
                                 ["Example Translator", "Example Editor"])
                self.assertEqual(package.findtext(".//dc:publisher", namespaces=ns), "Example Press")
                self.assertEqual([role.text for role in package.findall(".//opf:meta[@property='role']", ns)],
                                 ["aut", "aut", "trl", "edt"])
                self.assertEqual(package.findtext(".//dc:date", namespaces=ns), "2001")
                self.assertEqual(package.findtext(".//dc:description", namespaces=ns), NOTE)
                self.assertEqual(package.find("opf:spine", ns).get("page-progression-direction"), "rtl")
                self.assertIsNotNone(package.find(".//opf:item[@properties='cover-image']", ns))
                content = ElementTree.fromstring(archive.read("EPUB/book.xhtml"))
                self.assertEqual((content.get("lang"), content.get("dir")), ("ckb", "rtl"))
                self.assertEqual(content.findtext(".//x:td", namespaces=ns), "Oat")
                nav = ElementTree.fromstring(archive.read("EPUB/nav.xhtml"))
                self.assertIsNotNone(nav.find(".//x:a[@epub:type='cover'][@href='cover.xhtml']", ns))
                for kind, expected in (
                    ("toc", ["page-1", "page-2", "page-4"]),
                    ("page-list", ["break-page-1", "break-page-2", "break-page-4"]),
                ):
                    listing = next(node for node in nav.findall(".//x:nav", ns)
                                   if node.get("{" + ns["epub"] + "}type") == kind)
                    targets = [link.get("href").split("#")[1] for link in listing.findall(".//x:a", ns)]
                    self.assertEqual(targets, expected)
                    for target in targets:
                        self.assertIsNotNone(content.find(f".//*[@id='{target}']"))
                self.assertEqual(len(content.findall(".//x:span[@epub:type='pagebreak']", ns)), 3)

    def test_state_uses_last_row_and_handles_missing_and_headerless_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            second = root / "second"
            second.mkdir()
            (root / "state.tsv").write_text(f"{ID}\tOK\tprivate.pdf\t2026-12-28 10:00:00\n"
                                            f"{ID}\tFAIL\tprivate.pdf\t2026-12-28 09:00:00\n"
                                            f"{OTHER}\tOK\tprivate.pdf\t2026-12-28 09:00:00\n")
            (second / "state.tsv").write_text(f"id\tstatus\tdetail\ttime\n"
                                              f"{OTHER}\tFAIL\tignored\t2026-12-28 08:00:00\n")
            self.assertEqual(held_pdfs([root / "manifest.tsv", second / "manifest.tsv",
                                      root / "missing" / "manifest.tsv"]), {OTHER})

    def test_source_and_built_files_have_no_legacy_name(self):
        names = tuple(value.encode() for value in ("Kurdi" + "pedia", "کوردی" + "پێدیا", "کوردی" + "پیدیا"))
        def clean(path, body):
            self.assertFalse(any(value.lower() in body.lower() for value in names), str(path))

        for path in ROOT.iterdir():
            if path.name == ".git":
                continue
            for file in (path.rglob("*") if path.is_dir() else [path]):
                if not file.is_file():
                    continue
                clean(file, file.read_bytes())
                if file.suffix == ".epub":
                    with ZipFile(file) as archive:
                        for member in archive.namelist():
                            clean(file.name + "/" + member, archive.read(member))

    def test_list_insertion_preserves_unrelated_shards(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            books = [{"id": str(100000000000000 + index)} for index in range(1200)]
            first, second = root / "one", root / "two"
            write_list(first, books)
            write_list(second, [*books[:419], {"id": ID}, *books[419:]])
            before = {path.name: path.read_bytes() for path in first.iterdir()}
            after = {path.name: path.read_bytes() for path in second.iterdir()}
            self.assertLessEqual(sum(before.get(name) != after.get(name) for name in before.keys() | after.keys()), 5)

    def test_rebuild_removes_previously_generated_text_and_enforces_size_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            project = root / "project"
            project.mkdir()
            shutil.copytree(ROOT / "web", project / "web")
            blocked = project / "blocked.tsv"
            blocked.write_text(BLOCK_HEADER)
            manifest = root / "manifest.tsv"
            manifest.write_text("id\tfolder\tcategory\ttitle\talso_in\turl\n"
                                f"{ID}\tscience\tزانست\tTitle\t\thttps://example.invalid/{ID}\n"
                                f"{OTHER}\tscience\tزانست\tOmitted\t\thttps://example.invalid/{OTHER}\n")
            (root / "state.tsv").write_text(f"{ID}\tOK\tprivate.pdf\t2026-12-28\n")
            ocr = root / "ocr" / "science" / "science"
            ocr.mkdir(parents=True)
            (ocr / f"Title [{ID}].txt").write_text("=== page 1 ===\nFinished.")
            output = project / "docs"
            with patch("build.write_icon", lambda path, *_: path.touch()):
                first = build([manifest], output, ocr.parents[1], project=project)
                fingerprint = (output / ".pirtuk-build").read_text()
                self.assertEqual(first, build([manifest], output, ocr.parents[1], project=project))
                self.assertEqual((output / ".pirtuk-build").read_text(), fingerprint)
                self.assertTrue((output / "epub" / f"{ID}.epub").is_file())
                self.assertFalse((output / "text").exists())
                self.assertFalse((output / "book" / OTHER).exists())
                self.assertNotIn("example.invalid", (output / "data" / "search.json").read_text())
                self.assertNotIn("private.pdf", (output / "data" / "search.json").read_text())
                self.assertTrue((output / "404.html").is_file())
                blocked.write_text(BLOCK_HEADER + f"{ID}\tRemoval request\t2026-01-01\n")
                with patch("build.MAX_SITE_BYTES", 1), self.assertRaisesRegex(ValueError, "exceeds"):
                    build([manifest], output, ocr.parents[1], project=project)
                self.assertEqual((output / ".pirtuk-build").read_text(), fingerprint)
                with patch("sys.stderr"):
                    published, preparation, omitted, _, _, skipped = build([manifest], output, ocr.parents[1], project=project)
            self.assertEqual((published, preparation, omitted, skipped), (0, 1, 1, 1))
            self.assertFalse((output / "epub" / f"{ID}.epub").exists())
            self.assertTrue((output / "book" / ID / "index.html").is_file())
            self.assertEqual(json.loads((output / "data" / "blocked.json").read_text()), [ID])


if __name__ == "__main__":
    unittest.main()
