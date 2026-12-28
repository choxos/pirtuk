import tempfile
import unittest
from pathlib import Path

from build import check_output, check_source, digest, parse_ocr, read_rights, select_ocr


HEADER = "id\tbasis\tevidence\tauthor\tyear\n"
ID = "20181124204847163162"


class BuildTests(unittest.TestCase):
    def test_rights_reject_incomplete_duplicate_and_test_only_entries(self):
        with tempfile.TemporaryDirectory() as folder:
            table = Path(folder) / "rights.tsv"
            valid = f"{ID}\tpermission\thttps://example.org/license\tExample Author\t2020\n"
            table.write_text(HEADER)
            self.assertEqual(read_rights(table), {})
            table.write_text(HEADER + valid)
            self.assertEqual(list(read_rights(table)), [ID])
            for row in (valid * 2, valid.replace("Example Author", ""), valid.replace("permission", "local-test")):
                table.write_text(HEADER + row)
                with self.assertRaises(ValueError):
                    read_rights(table)
            self.assertEqual(list(read_rights(table, local_test=True)), [ID])

    def test_ocr_uses_only_listed_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            group = root / "group" / "category"
            group.mkdir(parents=True)
            (group / f"Title [{ID}].txt").write_text("=== page 1 ===\nFirst page.")
            (group / "Unlisted [12345678901234567890].txt").write_text("Invalid and unlisted.")
            self.assertEqual(list(select_ocr(root, {})), [])
            outputs = dict(select_ocr(root, {ID: {}}))
            self.assertEqual(list(outputs), [ID])
            self.assertEqual(outputs[ID][0]["anchor"], "page-1")

    def test_output_and_repository_reject_unlisted_material(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "docs"
            text = output / "text"
            text.mkdir(parents=True)
            (text / "guide.json").write_text("[]")
            marker = output / ".pirtuk-build"
            marker.write_text(digest(output))
            check_output(output, {})
            fulltext = text / f"{ID}.json"
            fulltext.write_text("[]")
            with self.assertRaisesRegex(ValueError, "unverified"):
                check_output(output, {ID: {}})
            marker.write_text(digest(output))
            with self.assertRaisesRegex(ValueError, "current rights"):
                check_output(output, {})
            check_source(root, output, {ID: {}})
            (root / "scanned.pdf").touch()
            with self.assertRaisesRegex(ValueError, "Unexpected source file"):
                check_source(root, output, {ID: {}})

    def test_parse_ocr_preserves_numbers_empty_pages_and_paragraphs(self):
        result = parse_ocr("\ufeff=== page 1 ===\r\nFirst line\r\ncontinues.\r\n\r\nSecond.\r\n"
                           "=== page 2 ===\r\n\r\n=== page 4 ===\r\nFourth.")
        self.assertEqual(result, [
            {"anchor": "page-1", "page": 1, "paragraphs": ["First line continues.", "Second."]},
            {"anchor": "page-2", "page": 2, "paragraphs": []},
            {"anchor": "page-4", "page": 4, "paragraphs": ["Fourth."]},
        ])
        for malformed in ("No page", "=== page 1 ===", "=== page 3 ===\na\n=== page 3 ===\nb"):
            with self.assertRaises(ValueError):
                parse_ocr(malformed)


if __name__ == "__main__":
    unittest.main()
