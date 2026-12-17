#!/usr/bin/env python3
"""Convert the desktop's gettext catalogs to JSON for the web client.

Reads localization/i18n/<lang>/OrcaSlicer_<lang>.po and writes, into the
output directory:

  <lang>.json   one catalog per language (format in webui/protocol/i18n.md)
  index.json    the languages, with native names and how much is translated

The client looks messages up by their English msgid, as the desktop does, so
strings it shares with the desktop (setting labels, tooltips, tab names) need
no work of their own. Untranslated and fuzzy entries are left out: the client
falls back to the msgid, as gettext does.

Usage: po2json.py [--i18n DIR] [--output DIR] [--languages de,fr ...]
"""

import argparse
import json
import re
import sys
from pathlib import Path

FORMAT = 1
CONTEXT_SEPARATOR = "\x04"  # gettext's msgctxt/msgid separator

# Native names, as a language picker should show them.
NATIVE_NAMES = {
    "ca": "Català",
    "cs": "Čeština",
    "de": "Deutsch",
    "en": "English",
    "es": "Español",
    "eu": "Euskara",
    "fr": "Français",
    "hu": "Magyar",
    "it": "Italiano",
    "ja": "日本語",
    "ko": "한국어",
    "lt": "Lietuvių",
    "nl": "Nederlands",
    "pl": "Polski",
    "pt_BR": "Português (Brasil)",
    "ru": "Русский",
    "sv": "Svenska",
    "th": "ไทย",
    "tr": "Türkçe",
    "uk": "Українська",
    "vi": "Tiếng Việt",
    "zh_CN": "中文(简体)",
    "zh_TW": "中文(繁體)",
}

# A plural expression may only hold these tokens; the client evaluates it with
# its own small parser, never with eval.
PLURAL_TOKENS = re.compile(r"\s*(n|\d+|==|!=|<=|>=|&&|\|\||[-+*/%<>!?:()])")

ESCAPES = {"n": "\n", "t": "\t", "r": "\r", '"': '"', "\\": "\\", "a": "\a", "b": "\b", "f": "\f", "v": "\v"}


class PoError(Exception):
    pass


def unquote(text, where):
    """Decode one C string literal from a .po line."""
    if len(text) < 2 or text[0] != '"' or text[-1] != '"':
        raise PoError(f"{where}: expected a quoted string")
    body = text[1:-1]
    out = []
    i = 0
    while i < len(body):
        c = body[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        if i + 1 >= len(body):
            raise PoError(f"{where}: dangling backslash")
        e = body[i + 1]
        if e in ESCAPES:
            out.append(ESCAPES[e])
            i += 2
        elif e in "01234567":
            j = i + 1
            while j < len(body) and j < i + 4 and body[j] in "01234567":
                j += 1
            out.append(chr(int(body[i + 1:j], 8)))
            i = j
        else:
            raise PoError(f"{where}: unknown escape \\{e}")
    return "".join(out)


def parse_po(text, name="<po>"):
    """Parse a .po file into a list of entries.

    Each entry is a dict with msgctxt, msgid, msgid_plural, msgstr (a list of
    forms) and fuzzy. Obsolete (#~) entries are skipped.
    """
    entries = []
    entry = None
    field = None  # (key, index) the next continuation line belongs to
    flags = set()

    def finish():
        nonlocal entry
        if entry is not None:
            if "msgid" not in entry:
                raise PoError(f"{name}: entry without msgid")
            entries.append(entry)
        entry = None

    for lineno, raw in enumerate(text.splitlines(), 1):
        where = f"{name}:{lineno}"
        line = raw.strip()
        if not line:
            finish()
            field = None
            flags = set()
            continue
        if line.startswith("#~"):
            continue
        if line.startswith("#,"):
            flags.update(f.strip() for f in line[2:].split(","))
            continue
        if line.startswith("#"):
            continue
        if line.startswith('"'):
            if field is None or entry is None:
                raise PoError(f"{where}: string without a keyword")
            key, index = field
            if index is None:
                entry[key] += unquote(line, where)
            else:
                entry[key][index] += unquote(line, where)
            continue

        keyword, _, rest = line.partition(" ")
        rest = rest.strip()
        m = re.fullmatch(r"msgstr\[(\d+)\]", keyword)
        if keyword in ("msgctxt", "msgid") and entry is not None and "msgid" in entry:
            # A new entry that follows the previous one without a blank line.
            finish()
            field = None
        if entry is None:
            entry = {"msgctxt": None, "msgid_plural": None, "msgstr": [], "fuzzy": "fuzzy" in flags}
            flags = set()
        if keyword in ("msgctxt", "msgid", "msgid_plural"):
            entry[keyword] = unquote(rest, where)
            field = (keyword, None)
        elif keyword == "msgstr":
            entry["msgstr"] = [unquote(rest, where)]
            field = ("msgstr", 0)
        elif m:
            index = int(m.group(1))
            if index != len(entry["msgstr"]):
                raise PoError(f"{where}: msgstr[{index}] out of order")
            entry["msgstr"].append(unquote(rest, where))
            field = ("msgstr", index)
        else:
            raise PoError(f"{where}: unknown keyword {keyword!r}")
    finish()
    return entries


def parse_header(entries, name):
    """Return the header fields of the catalog (the entry with an empty msgid)."""
    for e in entries:
        if e["msgid"] == "" and e["msgctxt"] is None:
            fields = {}
            for line in e["msgstr"][0].split("\n"):
                key, sep, value = line.partition(":")
                if sep:
                    fields[key.strip()] = value.strip()
            return fields
    raise PoError(f"{name}: no header entry")


def parse_plural_forms(value, name):
    m = re.fullmatch(r"nplurals\s*=\s*(\d+)\s*;\s*plural\s*=\s*(.+?);?", value or "")
    if not m:
        raise PoError(f"{name}: cannot read Plural-Forms {value!r}")
    nplurals = int(m.group(1))
    expression = m.group(2).strip()
    pos = 0
    while pos < len(expression):
        t = PLURAL_TOKENS.match(expression, pos)
        if not t or t.end() == pos:
            raise PoError(f"{name}: unsupported token in plural expression {expression!r} at {pos}")
        pos = t.end()
    return nplurals, expression


def convert(text, language, name="<po>"):
    """Convert one catalog's text; returns (catalog dict, number of translated messages)."""
    entries = parse_po(text, name)
    header = parse_header(entries, name)
    nplurals, plural = parse_plural_forms(header.get("Plural-Forms"), name)
    messages = {}
    for e in entries:
        if e["msgid"] == "" or e["fuzzy"]:
            continue
        key = e["msgid"] if e["msgctxt"] is None else e["msgctxt"] + CONTEXT_SEPARATOR + e["msgid"]
        if e["msgid_plural"] is None:
            if len(e["msgstr"]) != 1:
                raise PoError(f"{name}: {e['msgid']!r} has plural forms but no msgid_plural")
            if e["msgstr"][0]:
                messages[key] = e["msgstr"][0]
        else:
            forms = e["msgstr"]
            if len(forms) != nplurals:
                raise PoError(f"{name}: {e['msgid']!r} has {len(forms)} plural forms, Plural-Forms says {nplurals}")
            # A plural entry with any empty form is incomplete: leave it out
            # so the client falls back to the English forms as a whole.
            if all(forms):
                messages[key] = forms
    catalog = {
        "format": FORMAT,
        "language": language,
        "nplurals": nplurals,
        "plural": plural,
        "messages": dict(sorted(messages.items())),
    }
    return catalog


def count_messages(pot_text, name):
    return sum(1 for e in parse_po(pot_text, name) if e["msgid"] != "")


def add_web_messages(catalog, messages):
    """Fill gaps without overriding desktop translations or plural forms."""
    for key, text in messages.items():
        if (not isinstance(text, str) or not text.strip()
                or re.findall(r"%[sd]", key) != re.findall(r"%[sd]", text)
                or any(token not in text for token in re.findall(r"--[a-z-]+|orca-server|webui/client", key))
                or key.count("\n") != text.count("\n")
                or key.endswith(" ") != text.endswith(" ")
                or key.startswith(" ") != text.startswith(" ")):
            raise PoError(f"{catalog['language']}: invalid web translation for {key!r}")
        catalog["messages"].setdefault(key, text)


def main(argv=None):
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--i18n", type=Path, default=root / "localization" / "i18n", help="the catalogs' directory")
    parser.add_argument("--output", type=Path, required=True, help="directory for <lang>.json and index.json")
    parser.add_argument("--languages", help="comma-separated languages to convert (default: all)")
    args = parser.parse_args(argv)

    wanted = set(args.languages.split(",")) if args.languages else None
    pot = args.i18n / "OrcaSlicer.pot"
    total = count_messages(pot.read_text(encoding="utf-8"), str(pot)) if pot.exists() else None

    args.output.mkdir(parents=True, exist_ok=True)
    index = []
    try:
        for po in sorted(args.i18n.glob("*/OrcaSlicer_*.po")):
            language = po.parent.name
            if wanted is not None and language not in wanted:
                continue
            if po.name != f"OrcaSlicer_{language}.po":
                raise PoError(f"{po}: file name does not match its directory")
            catalog = convert(po.read_text(encoding="utf-8"), language, str(po))
            desktop_count = len(catalog["messages"])
            web = root / "webui" / "translations" / f"{language}.json"
            if args.i18n == root / "localization" / "i18n" and web.exists():
                supplement = json.loads(web.read_text(encoding="utf-8"))
                messages = supplement["messages"]
                if supplement.get("# Needs human review"):
                    # Keep the original warning available for decisions about
                    # machinery, deletion, credentials and third-party code.
                    catalog["showSource"] = [
                        key for key in messages if key not in catalog["messages"]
                        and (key.endswith("?") or key.startswith((
                            "I agree", "I verified", "Anyone who", "Orca will download",
                            "Only print", "Permanently delete", "Check the printer,",
                            "Use a trusted", "Enable LAN", "Verify the nozzle",
                            "Transfer this slice", "Heat nozzle", "This will upload")))
                    ]
                add_web_messages(catalog, messages)
            (args.output / f"{language}.json").write_text(
                json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            index.append({
                "code": language,
                "name": NATIVE_NAMES.get(language, language),
                "translated": desktop_count,
                "total": total,
            })
    except PoError as e:
        print(f"po2json: {e}", file=sys.stderr)
        return 1
    if wanted is not None and len(index) != len(wanted):
        missing = sorted(wanted - {i["code"] for i in index})
        print(f"po2json: no catalog for {', '.join(missing)}", file=sys.stderr)
        return 1
    (args.output / "index.json").write_text(
        json.dumps({"format": FORMAT, "languages": index}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"po2json: wrote {len(index)} catalogs to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
