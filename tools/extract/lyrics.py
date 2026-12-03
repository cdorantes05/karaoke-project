"""Turn pasted lyrics into words and display syllables for alignment.

Pure Python (no models) so it can be unit-tested.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

VOWELS = set("aeiouy")
# Two-consonant clusters that usually start a syllable together ("ta-ble", "a-gain" stays a-gain).
ONSETS = {"bl", "br", "ch", "cl", "cr", "dr", "fl", "fr", "gl", "gr", "ph", "pl", "pr", "sh", "sk", "sl",
          "sm", "sn", "sp", "st", "sw", "th", "tr", "wh", "wr"}
SHORT_E_WORDS = {"the", "me", "he", "she", "be", "we", "ye"}


@dataclass
class Word:
    norm: str                  # lowercase letters and apostrophes: what the aligner sees
    syllables: list[str]       # display text per syllable; joined syllables end in "-"
    spans: list[tuple[int, int]] = field(default_factory=list)  # [start, end) of each syllable in norm
    new_line: bool = False     # first word of a lyric line


def parse_lyrics(text: str) -> list[list[Word]]:
    """Lines of words. Blank lines, '#' comments and punctuation-only tokens are skipped;
    hyphenated words ("four-wheel") become separate words."""
    lines = []
    for raw in text.splitlines():
        raw = raw.strip()
        if not raw or raw.startswith("#"):
            continue
        words = []
        for token in raw.split():
            for part in re.split(r"[-‐-―]+", token):
                word = make_word(part)
                if word:
                    words.append(word)
        if words:
            words[0].new_line = True
            lines.append(words)
    return lines


def make_word(token: str) -> Word | None:
    letters = [i for i, c in enumerate(token) if c.isalpha() or c in "'’"]
    alpha = [i for i in letters if token[i].isalpha()]
    if not alpha:
        return None
    first, last = letters[0], letters[-1]
    core = token[first:last + 1]
    core = "".join(c for c in core if c.isalpha() or c in "'’")
    norm = core.lower().replace("’", "'")
    norm = "".join(c for c in norm if "a" <= c <= "z" or c == "'")
    if not any(c.isalpha() for c in norm):
        return None
    if len(norm) != len(core):
        # Accented letters: align the plain-ASCII version, show the original as one syllable.
        return Word(norm, [token], [(0, len(norm))])

    spans = syllable_spans(norm)
    lead, trail = token[:first], token[last + 1:]
    syllables = []
    for k, (a, b) in enumerate(spans):
        text = core[a:b]
        if k == 0:
            text = lead + text
        if k == len(spans) - 1:
            text += trail
        else:
            text += "-"
        syllables.append(text)
    return Word(norm, syllables, spans)


def syllable_spans(word: str) -> list[tuple[int, int]]:
    """Split a lowercase word into syllables by vowel groups. A heuristic: good enough to
    place lyrics on notes, not a dictionary hyphenator."""
    nuclei = []  # (start, end) of each vowel group that is sounded
    i = 0
    while i < len(word):
        if is_vowel(word, i):
            j = i
            while j < len(word) and is_vowel(word, j):
                j += 1
            nuclei.append((i, j))
            i = j
        else:
            i += 1
    if len(nuclei) > 1 and is_silent(word, nuclei[-1]):
        nuclei.pop()
    if len(nuclei) <= 1:
        return [(0, len(word))]

    cuts = []
    for (_, a), (b, _) in zip(nuclei, nuclei[1:]):
        cluster = word[a:b].replace("'", "")
        if cluster == "x":
            cuts.append(b)                      # "box-es": x closes the syllable
        elif len(cluster) <= 1:
            cuts.append(a)                     # one consonant starts the next syllable: "pre-tty"
        elif cluster[-2:] in ONSETS and not (len(cluster) == 2 and cluster in ("st", "sk", "sp")):
            cuts.append(b - 2)                  # "pro-bly", "a-gain"
        else:
            cuts.append(a + 1)                  # "twin-kle", "whis-key", "lit-tle"
    bounds = [0, *cuts, len(word)]
    return [(bounds[k], bounds[k + 1]) for k in range(len(bounds) - 1)]


def is_vowel(word: str, i: int) -> bool:
    c = word[i]
    if c == "y":
        return i > 0 and word[i - 1] not in VOWELS  # consonant at the start of a word or after a vowel
    return c in VOWELS


def is_silent(word: str, nucleus: tuple[int, int]) -> bool:
    """Silent final e ("time"), and -ed/-es that don't add a syllable ("slashed", "tires")."""
    a, b = nucleus
    if word[a:b] != "e" or word in SHORT_E_WORDS:
        return False
    if b == len(word):
        # "little": consonant + le is its own syllable
        return not (a >= 2 and word[a - 1] == "l" and word[a - 2] not in VOWELS)
    if b == len(word) - 1 and word[-1] == "d":
        return word[a - 1] not in "td"
    if b == len(word) - 1 and word[-1] == "s":
        return word[a - 1] not in "sxzcg" and word[a - 2:a] not in ("ch", "sh")
    return False
