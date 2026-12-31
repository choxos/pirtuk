"""Restore the Kurdish vowel ە where a transcription has the consonant ه."""
from functools import lru_cache
import re
from pathlib import Path

WORD = re.compile(r"[\u0620-\u065f\u066e-\u06d3\u06d5-\u06ef\u06fa-\u06ff\u200c]+")
SORANI = re.compile("[ێۆڕڵ]")
FOREIGN_WORD = re.compile(r"^(?:[وبفك]?ال|لل)\w{2,}|[ةأإ]|[\u064b-\u0650\u0652]")
FOREIGN_LINE = re.compile(r"^(?:في|فی|من|على|علی|عن|إلى|الى|است|را|از|این|می|های)$")
VOWELS = "اۆێەآ"


def skeleton(word):
    return word.replace("\u200c", "").replace("ە", "ه").replace("ھ", "ه")


def by_position(word):
    """Read ه as a consonant at the start of a word and next to a vowel, otherwise as ە."""
    # The stem هەڵ keeps its consonant inside compounds.
    word = re.sub("هه(?=ڵ)", "هە", word)
    result = ""
    for index, char in enumerate(word):
        if char == "ه" and index and result[-1] not in VOWELS and word[index + 1:index + 2] not in tuple(VOWELS):
            char = "ە"
        result += char
    return result


@lru_cache(maxsize=None)
def read_words(path=Path(__file__).with_name("letters.txt")):
    """Load the words whose spelling by_position does not predict."""
    return {skeleton(word): word for word in path.read_text(encoding="utf-8").split()}


def fix_word(word, words):
    if "ه" not in word or FOREIGN_WORD.search(word):
        return word
    if "ھ" in word:
        # The consonant has its own letter here, so every other ه is the vowel.
        return word.replace("ه\u200c", "ە").replace("ه", "ە")
    if "ه\u200c" in word:
        # Older encoding: ه followed by a non-joiner is the vowel, as is a final ه after a consonant.
        word = word.replace("ه\u200c", "ە")
        return word[:-1] + "ە" if len(word) > 1 and word[-1] == "ه" and word[-2] not in VOWELS else word
    key = skeleton(word)
    return words.get(key) or by_position(key)


def is_foreign(line):
    found = WORD.findall(line)
    marks = sum(bool(FOREIGN_WORD.search(word) or FOREIGN_LINE.match(word)) for word in found)
    return marks * (10 if SORANI.search(line) else 5) >= len(found) * (6 if SORANI.search(line) else 1) and marks > 0


def fix_text(text, words):
    return "\n".join(line if is_foreign(line) else WORD.sub(lambda match: fix_word(match[0], words), line)
                     for line in text.split("\n"))


def needs_fix(page):
    """A Sorani page normally has several times more ە than ه."""
    consonants, vowels = page.count("ه"), page.count("ە")
    return bool(SORANI.search(page)) and consonants * 7 > (consonants + vowels) * 3


def fix_page(page, words):
    return fix_text(page, words) if needs_fix(page) else page
