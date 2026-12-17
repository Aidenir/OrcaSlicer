"""Tests for po2json.py. Run: python3 -m unittest discover -s webui/tools/tests"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import po2json  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
I18N = REPO / "localization" / "i18n"

HEADER = r'''msgid ""
msgstr ""
"Language: xx\n"
"Plural-Forms: nplurals=3; plural=(n==1 ? 0 : n>=2 && n<=4 ? 1 : 2);\n"
'''


def catalog(body, header=HEADER):
    return po2json.convert(header + "\n" + body, "xx", "test.po")


class ParseTest(unittest.TestCase):
    def test_simple_context_and_multiline(self):
        c = catalog(r'''
msgid "Prepare"
msgstr "Vorbereiten"

msgctxt "Device status"
msgid "Prepare"
msgstr "Vorbereitung"

msgid ""
"Two "
"lines\n"
msgstr ""
"Zwei "
"Zeilen\n"
''')
        self.assertEqual(c["messages"], {
            "Prepare": "Vorbereiten",
            "Device status\x04Prepare": "Vorbereitung",
            "Two lines\n": "Zwei Zeilen\n",
        })
        self.assertEqual(c["nplurals"], 3)
        self.assertEqual(c["plural"], "(n==1 ? 0 : n>=2 && n<=4 ? 1 : 2)")
        self.assertEqual(c["language"], "xx")

    def test_skips_untranslated_fuzzy_obsolete_and_incomplete_plurals(self):
        c = catalog(r'''
msgid "Empty"
msgstr ""

#, fuzzy, c-format
msgid "Fuzzy %d"
msgstr "Flou %d"

#~ msgid "Old"
#~ msgstr "Alt"

msgid "%1% file"
msgid_plural "%1% files"
msgstr[0] "a"
msgstr[1] ""
msgstr[2] "c"

msgid "%1% object"
msgid_plural "%1% objects"
msgstr[0] "%1% objekt"
msgstr[1] "%1% objekty"
msgstr[2] "%1% objektů"
''')
        self.assertEqual(c["messages"], {"%1% object": ["%1% objekt", "%1% objekty", "%1% objektů"]})

    def test_escapes(self):
        c = catalog(r'''
msgid "a\tb \"q\" \\ \101"
msgstr "x\ty \"q\" \\ \101"
''')
        self.assertEqual(c["messages"], {'a\tb "q" \\ A': 'x\ty "q" \\ A'})

    def test_errors(self):
        cases = {
            "wrong form count": r'''
msgid "a"
msgid_plural "b"
msgstr[0] "x"
msgstr[1] "y"
''',
            "unknown keyword": 'msgidx "a"\nmsgstr "b"\n',
            "unknown escape": 'msgid "a\\q"\nmsgstr "b"\n',
            "string without a keyword": '"orphan"\n',
        }
        for name, body in cases.items():
            with self.subTest(name), self.assertRaises(po2json.PoError):
                catalog(body)

    def test_rejects_plural_expression_with_other_tokens(self):
        header = HEADER.replace("(n==1 ? 0 : n>=2 && n<=4 ? 1 : 2)", "alert(1)")
        with self.assertRaises(po2json.PoError):
            catalog('msgid "a"\nmsgstr "b"\n', header)

    def test_needs_header(self):
        with self.assertRaises(po2json.PoError):
            po2json.convert('msgid "a"\nmsgstr "b"\n', "xx", "test.po")


class RealCatalogsTest(unittest.TestCase):
    def test_web_messages(self):
        data = {"language": "sv", "messages": {"Open": "Öppna"}}
        po2json.add_web_messages(data, {"Open": "Fel", "Layer %d": "Lager %d"})
        self.assertEqual(data["messages"], {"Open": "Öppna", "Layer %d": "Lager %d"})
        for bad in ["", "%d %s", "%s", "%s %d ", "%s\n%d"]:
            with self.assertRaises(po2json.PoError):
                po2json.add_web_messages(data, {"%s %d": bad})

    def test_every_catalog_converts(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(po2json.main(["--output", out]), 0)
            index = json.loads((Path(out) / "index.json").read_text(encoding="utf-8"))
            codes = [lang["code"] for lang in index["languages"]]
            self.assertEqual(codes, sorted(p.name for p in I18N.iterdir() if p.is_dir()))
            for lang in index["languages"]:
                self.assertIn(lang["code"], po2json.NATIVE_NAMES, "add the language's native name")
            de = json.loads((Path(out) / "de.json").read_text(encoding="utf-8"))
            self.assertEqual(de["messages"]["Prepare"], "Vorbereiten")
            self.assertEqual(de["nplurals"], 2)
            for code in set(codes) - {"en"}:
                messages = json.loads((Path(out) / f"{code}.json").read_text(encoding="utf-8"))["messages"]
                for key in ["Set password", "Run script", "Upload only", "Start print"]:
                    self.assertNotEqual(messages[key], key)

    def test_selected_languages_and_missing_language(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(po2json.main(["--output", out, "--languages", "fr,ja"]), 0)
            self.assertEqual(sorted(p.name for p in Path(out).iterdir()), ["fr.json", "index.json", "ja.json"])
            self.assertEqual(po2json.main(["--output", out, "--languages", "fr,xx"]), 1)


if __name__ == "__main__":
    unittest.main()
