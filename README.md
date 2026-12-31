# Pirtuk

Pirtuk is a Central Kurdish (Sorani) library and offline web reader. Read and download published books as EPUBs, or open a personal EPUB on the device. Google Drive sync is not built.

## Build

Use Python 3.10 or later. Pass one or more catalog manifests and, to publish finished transcriptions, the OCR directory.

```sh
python3 -B build.py path/to/science/manifest.tsv path/to/history/manifest.tsv --ocr-root path/to/ocr/sorani
python3 -B -m unittest discover -s tests
```

An optional `state.tsv` beside each manifest lists books whose PDFs are held. The catalog includes readable books and books with a final `OK` status. When states overlap across files, the latest timestamp wins.

Keep OCR outside the repository in `group/category/Title [ID].txt`. Each page starts with an `=== page N ===` marker. Serve `docs/` at `/pirtuk/`. GitHub Pages can serve it from `main:/docs`.

## Permission and removal

Texts are published with permission, as confirmed by the maintainer. Transcriptions are machine produced and may contain errors. A rights holder can [open a GitHub issue](https://github.com/choxos/pirtuk/issues/new) with the book link or ID to request removal. Add the ID, reason, and date in `YYYY-MM-DD` format to `blocked.tsv` and rebuild to remove the EPUB. If the PDF is held, the catalog entry stays available. `rights.tsv` can record optional details by book, including author, year, a specific basis, and evidence.

The MIT license covers the code only. It does not cover the catalog or book texts. Vazirmatn is distributed under the SIL Open Font License in `web/OFL.txt`.

## Credits and scan marks

`credits.tsv` records credits transcribed from the books. Separate multiple names with ` | `. Leave fields empty when the book does not identify them. Put a reviewed replacement row in `credits-overrides.tsv`. A replacement can deliberately clear a value. The author and year in `rights.tsv` take precedence.

To extract credits for new books, supply the extraction command and model through arguments or environment variables, and keep the page evidence outside the repository.

```sh
python3 -B credits.py path/to/ocr/sorani --command "$PIRTUK_CREDITS_COMMAND" --model "$PIRTUK_CREDITS_MODEL" --report path/to/credits-evidence.jsonl
```

Review each result against its cited page. Only names present on the cited pages are accepted. The command stops when the shared quota is reached. Use `--workers 2` to run two calls at a time.

Some transcriptions use the letter `ه` where the page prints the vowel `ە`. The build and the credits step correct this on affected pages. `letters.txt` lists the words that the spelling rule in `letters.py` does not predict.

`stamps.tsv` contains reviewed scan marks. The build removes matching lines and distinct edge fragments. It also excludes a reviewed standalone sharing card. Pass `--cleaning-report` with an output path outside the repository to log removals by book and page.
