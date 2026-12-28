"""Remove reviewed marks while retaining book references and publisher text."""
import csv
import hashlib
import re
import unicodedata

SEPARATORS = re.compile(r"(\t+|[|｜]+| {3,})")
BOILERPLATE = re.compile(
    r"This request was blocked by [A-Za-z]+['’]s filters\. They can occasionally trigger by mistake "
    r"on safe coding, security, or biology-related queries\. Please try rephrasing your prompt\. "
    r"You can \[send feedback\]\(https://[a-z]+\.google\.com/docs/troubleshooting#file-bug\) "
    r"or read more about \[our policies here\]\(https://policies\.google\.com/terms/[\w-]+/use-policy\)\."
)


def stamp_key(text):
    folded = unicodedata.normalize("NFKD", text).casefold().translate(
        str.maketrans({"ە": "ه", "ي": "ی", "ى": "ی", "ك": "ک", "ھ": "ه"})
    )
    return "".join(char for char in folded if char.isalnum()).removeprefix("https").removeprefix("http").removeprefix("www")


def reviewed_stamps(path):
    if not path.exists():
        return {}
    with path.open(encoding="utf-8", newline="") as stream:
        entries = csv.DictReader(stream, delimiter="\t")
        if entries.fieldnames != ["label", "text"]:
            raise ValueError("Invalid stamp list header")
        result = {}
        for row in entries:
            text = row["text"]
            key = text if re.fullmatch(r"sha256:[0-9a-f]{64}", text) else stamp_key(text)
            if not key or not row["label"] or key in result:
                raise ValueError("Invalid or repeated stamp")
            result[key] = row["label"]
        return result


def clean_page(body, stamps, record):
    lines = body.split("\n")
    # The fingerprint identifies a reviewed standalone sharing card, not surrounding pages.
    keys = [stamp_key(line) for line in lines]
    fingerprint = hashlib.sha256("\n".join(filter(None, keys)).encode()).hexdigest()
    if label := stamps.get("sha256:" + fingerprint):
        for line in lines:
            if line.strip():
                record(label, line, line)
        return ""
    clean = []
    for line in lines:
        # An exact transcription service notice is separate from any neighboring book text.
        def remove_notice(match):
            record("transcription-notice", line, match[0])
            return ""

        current = BOILERPLATE.sub(remove_notice, line)
        if label := stamps.get(stamp_key(current)):
            record(label, line, current)
            continue
        parts = SEPARATORS.split(current)
        first, last = 0, len(parts) - 1
        while first < last and (label := stamps.get(stamp_key(parts[first]))):
            record(label, line, parts[first])
            first += 2
        while last > first and (label := stamps.get(stamp_key(parts[last]))):
            record(label, line, parts[last])
            last -= 2
        clean.append("".join(parts[first:last + 1]))
    return "\n".join(clean)
