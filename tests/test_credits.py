import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from build import parse_ocr
from credits import (FIELDS, book_credits, chosen_pages, collect, read_credits,
                     validate_reply, write_credits)
from letters import fix_page, read_words
from stamps import reviewed_stamps

ID = "1234567890123456"
OTHER = "1234567890123457"
RESPONSE = {"authors": [{"value": "عەلی كه‌ریم", "page": 1}],
            "translators": [], "editors": [], "publisher": None, "year": None}


class CreditsTests(unittest.TestCase):
    def test_verifies_name_and_page_with_letter_and_spacing_variants(self):
        response = {**RESPONSE, "authors": [*RESPONSE["authors"],
                    {"value": "عەلی محەممەد", "page": 1}, {"value": "عەلی کەریم", "page": 2}]}
        accepted, rejected = validate_reply(json.dumps(response), {1: "نووسەر: عەلي کە ریم"})
        self.assertEqual(accepted["authors"], [{"value": "عەلي کە ریم", "page": 1}])
        self.assertEqual(len(rejected), 2)
        with self.assertRaises(ValueError):
            validate_reply(json.dumps({**RESPONSE, "publisher": "غير مطبوع"}), {1: ""})
        fenced = "```json\n" + json.dumps(RESPONSE) + "\n```\n"
        self.assertEqual(validate_reply(fenced * 2, {1: "عەلی كه‌ریم"}), validate_reply(json.dumps(RESPONSE), {1: "عەلی كه‌ریم"}))
        with self.assertRaises(ValueError):
            validate_reply("no object", {1: ""})
        response = {**RESPONSE, "year": {"value": "2011", "page": 1}}
        accepted, _ = validate_reply(json.dumps(response), {1: "٢٧١١ کوردی ٢٠١١ زایینی"})
        self.assertEqual(accepted["year"][0]["value"], "2011")
        accepted, _ = validate_reply(json.dumps(response), {1: "٢٠١١ کۆچی"})
        self.assertEqual(accepted["year"], [])

    def test_uses_first_eight_and_last_three_pages(self):
        pages = "".join(f"=== page {number} ===\nText\n" for number in range(1, 16))
        self.assertEqual(list(chosen_pages(pages)), [*range(1, 9), 13, 14, 15])

    def test_overrides_replace_even_empty_values(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            row = dict.fromkeys(FIELDS, "") | {"id": ID, "authors": "First", "year": "2000"}
            write_credits(root / "credits.tsv", {ID: row})
            write_credits(root / "credits-overrides.tsv", {ID: row | {"authors": "Revised", "year": ""}})
            self.assertEqual(book_credits(root), {ID: {"authors": ["Revised"]}})

    def test_resume_skips_rows_and_stops_on_quota(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            ledger, overrides = root / "credits.tsv", root / "credits-overrides.tsv"
            ocr = root / "ocr" / "science" / "science"
            ocr.mkdir(parents=True)
            for ident in (ID, OTHER):
                (ocr / f"Book [{ident}].txt").write_text("=== page 1 ===\nنووسەر: عەلی کەریم")
            report = root / "report.jsonl"
            with patch("credits.call_model", return_value=json.dumps(RESPONSE)) as call:
                self.assertEqual(collect(ocr.parents[1], ledger, overrides, report, "tool", "name", 1), 0)
                self.assertEqual(call.call_count, 2)
                self.assertEqual(collect(ocr.parents[1], ledger, overrides, report, "tool", "name", 1), 0)
                self.assertEqual(call.call_count, 2)
            self.assertEqual(len(read_credits(ledger)), 2)
            ledger.unlink()

            def quota(command, model, pages, scratch, stop):
                stop.set()
                return None

            with patch("credits.call_model", side_effect=quota) as call:
                self.assertEqual(collect(ocr.parents[1], ledger, overrides, report, "tool", "name", 1), 2)
                self.assertEqual(call.call_count, 1)
            self.assertFalse(ledger.exists())

    def test_stamp_removal_preserves_reference_and_embedded_words(self):
        stamps = reviewed_stamps(Path(__file__).resolve().parents[1] / "stamps.tsv")
        source = ("=== page 1 ===\nمُنْتَدَى  اقرأ الثقافي\n"
                  "www.iqra.ahlamontada.com\n"
                  "بارودۆخ\tهەواڵنامەی كتێب\n"
                  "نووسین لە هەواڵنامەی کتێب بڵاوکرایەوە.\n\n"
                  "Source: https://www.example.com/reference.")
        removals = []
        sections = parse_ocr(source, stamps, lambda *event: removals.append(event))
        self.assertEqual(len(removals), 3)
        self.assertEqual(sections[0]["paragraphs"],
                         ["بارودۆخ نووسین لە هەواڵنامەی کتێب بڵاوکرایەوە.", "Source: https://www.example.com/reference."])
        self.assertTrue(all(event[0] == 1 for event in removals))

    def test_vowel_letters_are_restored_only_where_needed(self):
        page = ("ههموو کتێبهکان له بهرههمی ئهو نووسهرهن\nهه\u200cڵبژاردنی ڕۆژه\u200cکه\u200c\n"
                "المصادر: دراسة في هذه الجامعة، وزارة الفلاحه")
        fixed = ("هەموو کتێبەکان لە بەرهەمی ئەو نووسەرەن\nهەڵبژاردنی ڕۆژەکە\n"
                 "المصادر: دراسة في هذه الجامعة، وزارة الفلاحه")
        self.assertEqual(fix_page(page, read_words()), fixed)
        self.assertEqual(fix_page(fixed, read_words()), fixed)
        good = "شاهۆ و عبدالله لە مەهابادەوە هاتن و لەگەڵ کەریم دەستیان بە کارەکە کردەوە"
        self.assertEqual(fix_page(good, read_words()), good)


if __name__ == "__main__":
    unittest.main()
