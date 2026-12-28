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
