# Pirtuk

Pirtuk is a Central Kurdish (Sorani) library and offline web reader. The catalog indexes Kurdipedia, and the original guide introduces the reader. Personal EPUBs open on the device. Google Drive sync is not built.

## Build

Use Python 3.10 or later. Pass the science and history manifests in that order.

```sh
python3 -B build.py path/to/science/manifest.tsv path/to/history/manifest.tsv
python3 -B -m unittest discover -s tests
```

Serve `docs/` at `/pirtuk/`. GitHub Pages can serve it from `main:/docs`.

## Clear a book

Add its catalog ID, basis, public HTTPS evidence URL, author and publication year to `rights.tsv`. Verify that the evidence covers redistribution of the exact book and edition. Use `public-domain`, `permission`, or `open-license` for the basis. Use `unknown` if the year is unknown. Keep OCR outside this repository in the `group/category/Title [ID].txt` layout. Pass its parent directory with `--ocr-root`. Number pages with `=== page N ===` markers. If clearance is withdrawn, remove the previous generated site before rebuilding so its old text cannot remain on disk.

The MIT license covers the code only. Vazirmatn is distributed under the SIL Open Font License in `web/OFL.txt`. Catalog records and book texts retain their respective rights.
