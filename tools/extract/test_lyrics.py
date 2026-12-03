import unittest

from lyrics import parse_lyrics, syllable_spans


def split(word):
    return [word[a:b] for a, b in syllable_spans(word)]


class SyllableTest(unittest.TestCase):
    def test_vowel_groups(self):
        self.assertEqual(split("twinkle"), ["twin", "kle"])
        self.assertEqual(split("little"), ["lit", "tle"])
        self.assertEqual(split("window"), ["win", "dow"])
        self.assertEqual(split("table"), ["ta", "ble"])
        self.assertEqual(split("happy"), ["hap", "py"])
        self.assertEqual(split("paper"), ["pa", "per"])

    def test_single_syllable_words(self):
        for word in ["the", "time", "stone", "jumped", "lakes", "yes", "boy", "night", "rain"]:
            self.assertEqual(split(word), [word], word)

    def test_sounded_endings(self):
        self.assertEqual(split("wanted"), ["wan", "ted"])
        self.assertEqual(split("boxes"), ["box", "es"])

    def test_spans_cover_word(self):
        for word in ["remembering", "yesterday", "everything", "o'clock", "rhythm"]:
            self.assertEqual("".join(split(word)), word)


class ParseTest(unittest.TestCase):
    def test_lines_words_and_display(self):
        lines = parse_lyrics("# comment\n\n… Hello, little window\n  \nSun-kissed day!\n")
        self.assertEqual(len(lines), 2)
        first = lines[0]
        self.assertEqual([w.norm for w in first], ["hello", "little", "window"])
        self.assertTrue(first[0].new_line)
        self.assertFalse(first[1].new_line)
        self.assertEqual(first[0].syllables, ["Hel-", "lo,"])
        self.assertEqual(first[2].syllables, ["win-", "dow"])
        self.assertEqual([w.norm for w in lines[1]], ["sun", "kissed", "day"])
        self.assertEqual(lines[1][2].syllables, ["day!"])

    def test_apostrophes_and_quotes(self):
        (line,) = parse_lyrics("'Cause we're \"on\" it")
        self.assertEqual([w.norm for w in line], ["'cause", "we're", "on", "it"])
        self.assertEqual(line[2].syllables, ['"on"'])

    def test_curly_apostrophe(self):
        (line,) = parse_lyrics("don’t")
        self.assertEqual(line[0].norm, "don't")


if __name__ == "__main__":
    unittest.main()
