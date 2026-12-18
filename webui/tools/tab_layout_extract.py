#!/usr/bin/env python3
"""Extract the desktop settings tabs' layout from src/slic3r/GUI/Tab.cpp into tab-layout.json.

The desktop builds each settings tab in code (TabPrint::build() and friends) from a few regular
calls: add_options_page(), new_optgroup(), append_single_option_line(), Line + append_line(),
create_line_with_widget(). This script parses those functions' statements, follows the calls, and
writes the tabs as data: tab -> pages -> groups -> lines -> options. The web client renders its
settings tabs from that file, so they keep the desktop's order and grouping after every upstream
merge.

Statements that are not layout (change handlers, validation callbacks) are recognised and skipped.
Anything else is an error: the script lists each unrecognised statement with its line and exits 1,
so a new construct upstream is noticed instead of silently dropped. tab_layout_overrides.json
lists the statements known to be safe to skip and the widgets the client must provide itself.

Usage: tab_layout_extract.py [--source Tab.cpp] [--overrides file] [--schema config-schema.json]
                             [--output tab-layout.json]
"""

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Union

FORMAT = 1
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE = ROOT / "src" / "slic3r" / "GUI" / "Tab.cpp"
DEFAULT_OVERRIDES = Path(__file__).resolve().parent / "tab_layout_overrides.json"

# Which functions build which tab, in the order the desktop calls them.
TABS = {
    "print": ["TabPrint::build"],
    "filament": ["TabFilament::build"],
    "printer": ["TabPrinter::build_fff"],
    "plate": ["TabPrintPlate::build"],
}


class ExtractError(Exception):
    pass


# ---------------------------------------------------------------------------------------------
# Lexing: comments out, statements and blocks in.
# ---------------------------------------------------------------------------------------------

def strip_comments(text: str) -> str:
    """Blank out // and /* */ comments, keeping string literals and every newline (for line numbers)."""
    out = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "'":
            j = i + 1
            while j < n and text[j] != c:
                j += 2 if text[j] == "\\" else 1
            out.append(text[i:j + 1])
            i = j + 1
        elif c == '"':
            # Adjacent literals ("a " "b") are one string: join them, and put the newlines between
            # them after it so line numbers stay right.
            parts, newlines = [], 0
            while True:
                j = i + 1
                while j < n and text[j] != '"':
                    j += 2 if text[j] == "\\" else 1
                parts.append(text[i + 1:j])
                k = j + 1
                while k < n and text[k] in " \t\r\n":
                    k += 1
                if k < n and text[k] == '"':
                    newlines += text.count("\n", j + 1, k)
                    i = k
                    continue
                i = j + 1
                break
            out.append('"' + "".join(parts) + '"' + "\n" * newlines)
        elif text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            i = j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("".join(ch if ch == "\n" else " " for ch in text[i:j]))
            i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)


def strip_preprocessor(text: str) -> str:
    """Blank out preprocessor lines, and the code under `#if 0` (up to its #else or #endif)."""
    out = []
    dead = []  # one entry per open #if: whether its current branch is dead
    for line in text.split("\n"):
        directive = line.strip()
        if directive.startswith("#"):
            word = directive[1:].strip().split(" ")[0]
            if word.startswith("if"):
                dead.append(re.fullmatch(r"#\s*if\s+0", directive) is not None)
            elif word in ("else", "elif") and dead:
                dead[-1] = not dead[-1] if word == "else" else False
            elif word == "endif" and dead:
                dead.pop()
            out.append("")
        else:
            out.append("" if any(dead) else line)
    return "\n".join(out)


@dataclass
class Stmt:
    text: str
    line: int


@dataclass
class Block:
    header: str  # "if (…)", "else", "for (…)", "" for a bare { } block
    line: int
    body: List[Union["Stmt", "Block"]] = field(default_factory=list)


CONTROL = re.compile(r"^(if|else\s+if|for|while|switch)\s*\(.*\)$|^else$|^do$|^$", re.S)


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def parse_block(text: str, start: int, first_line: int) -> (List[Union[Stmt, Block]], int):
    """Parse statements from text[start:] up to the matching '}' (or the end). Returns (nodes, end)."""
    nodes: List[Union[Stmt, Block]] = []
    i, n = start, len(text)
    buf_start = i
    depth = 0  # (), [] and expression braces within the current statement

    def line_at(pos: int) -> int:
        return first_line + text.count("\n", 0, pos)

    while i < n:
        c = text[i]
        if c == '"' or c == "'":
            j = i + 1
            while j < n and text[j] != c:
                j += 2 if text[j] == "\\" else 1
            i = j + 1
            continue
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
        elif c == "{":
            head = normalize(text[buf_start:i])
            if depth == 0 and CONTROL.match(head):
                body, end = parse_block(text, i + 1, first_line)
                nodes.append(Block(head, line_at(buf_start + len(text[buf_start:i]) - len(text[buf_start:i].lstrip())), body))
                i = end + 1
                buf_start = i
                continue
            depth += 1
        elif c == "}":
            if depth == 0:
                tail = normalize(text[buf_start:i])
                if tail:
                    raise ExtractError(f"line {line_at(buf_start)}: statement without ';': {tail}")
                return nodes, i
            depth -= 1
        elif c == ";" and depth == 0:
            raw = text[buf_start:i]
            stmt = normalize(raw)
            pos = buf_start + len(raw) - len(raw.lstrip())
            m = re.match(r"^((?:else\s+)?if\s*\(|for\s*\(|while\s*\()", stmt)
            if m:
                # A control statement without braces: split "if (cond) stmt" into a block.
                head_end = matching_paren(stmt, stmt.index("("))
                nodes.append(Block(stmt[:head_end + 1], line_at(pos), [Stmt(stmt[head_end + 1:].strip(), line_at(pos))]))
            elif stmt.startswith("else "):
                nodes.append(Block("else", line_at(pos), [Stmt(stmt[5:].strip(), line_at(pos))]))
            elif stmt:
                nodes.append(Stmt(stmt, line_at(pos)))
            buf_start = i + 1
        i += 1
    return nodes, n


def matching_paren(text: str, open_at: int) -> int:
    depth = 0
    i = open_at
    while i < len(text):
        c = text[i]
        if c == '"':
            j = i + 1
            while j < len(text) and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            i = j
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise ExtractError(f"unbalanced parentheses in: {text}")


def function_body(source: str, name: str) -> (str, int):
    """The text between the braces of the definition of <name>(…), and the line its body starts on."""
    m = re.search(r"^[\w:<>*& ]+?\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", source, re.M)
    if not m:
        raise ExtractError(f"function {name} not found")
    start = m.end()
    _, end = parse_block(source, start, 1)
    return source[start:end], source.count("\n", 0, start) + 1


# ---------------------------------------------------------------------------------------------
# Interpreting: follow the layout calls.
# ---------------------------------------------------------------------------------------------

STR = r'"((?:[^"\\]|\\.)*)"'
TR = r'(?:_?L|_u8L)\(\s*' + STR + r'\s*\)'  # L("…"), _L("…"), _u8L("…")
ICON = r'L?' + STR

P_PAGE = re.compile(r'^(?:auto\s+|PageShp\s+)?(\w+)\s*=\s*add_options_page\(\s*' + TR + r'\s*,\s*' + ICON + r'\s*(?:,\s*(\w+))?\s*\)$')
TITLE = r'(?:' + TR + r'|' + STR + r')'
P_GROUP = re.compile(r'^(?:auto\s+|ConfigOptionsGroupShp\s+)?(\w+)\s*=\s*(\w+)->new_optgroup\(\s*' + TITLE + r'\s*(?:,\s*' + ICON + r')?\s*(?:,[^)]*)?\)$')
P_SINGLE_KEY = re.compile(r'^(\w+)->append_single_option_line\(\s*' + STR + r'\s*(?:,\s*' + STR + r')?\s*(?:,\s*([\w.]+))?\s*\)$')
P_SINGLE_VAR = re.compile(r'^(\w+)->append_single_option_line\(\s*(\w+)\s*(?:,\s*' + STR + r')?\s*\)$')
P_GET_OPTION = re.compile(r'^(?:(?:auto|Option)\s+)?(\w+)\s*=\s*(\w+)->get_option\(\s*' + STR + r'\s*(?:,\s*([\w.]+))?\s*\)$')
P_OPT_HINT = re.compile(r'^(\w+)\.opt\.(\w+)\s*=\s*(.+)$')
P_LINE_NEW = re.compile(r'^(?:Line\s+|auto\s+)?(\w+)\s*=\s*(?:Line\s*)?\{(.*)\}$')
P_LINE_WIDGET = re.compile(r'^(\w+)\.widget\s*=', re.S)
P_LINE_HINT = re.compile(r'^(\w+)\.(full_width)\s*=\s*(\w+)$')
P_LINE_OPTION_CTOR = re.compile(r'^(\w+)\.append_option\(\s*Option\s*\{\s*\w+\s*,\s*' + STR + r'\s*\}\s*\)$')
P_OPTION_CTOR = re.compile(r'^Option\s+(\w+)\(\s*\w+\s*,\s*' + STR + r'\s*\)$')
P_DEF_DECL = re.compile(r'^ConfigOptionDef\s+(\w+)$')
P_DEF_FIELD = re.compile(r'^(\w+)\.(label|tooltip)\s*=\s*' + TR + r'$')
P_INT_DECL = re.compile(r'^(?:const\s+)?(?:size_t|int|unsigned)\s+(\w+)\s*=\s*(\d+)$')
P_INT_INC = re.compile(r'^(\w+)\+\+$')
P_PAGES_INSERT = re.compile(r'^m_pages\.insert\(\s*m_pages\.(begin|end)\(\)\s*([+-])\s*(\w+)\s*,\s*(\w+)\s*\)$')
P_CALL = re.compile(r'^(?:(?:auto|PageShp)\s+(\w+)\s*=\s*)?(\w+)\(([^()]*)\)$')
P_RETURN = re.compile(r'^return\s+(\w+)$')
P_RANGE_FOR = re.compile(r'^for \((?:const )?[\w:]+\s*&?\s*(\w+) : (\w+)\(\)\)$')
P_STRING_FOR = re.compile(r'^for \(\s*(?:const\s+)?(?:std::string|auto)\s*&?\s*(\w+)\s*:\s*(.+)\)$')
P_STRING_LIST = re.compile(r'^(?:const\s+)?std::vector<std::string>\s+(\w+)\s*=?\s*\{(.*)\}$')
P_FREE_CALL = re.compile(r'^(\w+)\((.*)\)$')
P_RANGE_LINE = re.compile(r'^(\w+)->append_single_option_line\(\s*(\w+)\.key\s*,\s*\w+\.\w+\s*(?:,\s*([\w.]+))?\s*\)$')
P_LINE_OPTION = re.compile(r'^(\w+)\.append_option\(\s*(\w+)->get_option\(\s*' + STR + r'\s*(?:,\s*([\w.]+))?\s*\)\s*\)$')
P_LINE_OPTION_VAR = re.compile(r'^(\w+)\.append_option\(\s*(\w+)\s*\)$')
P_LINE_PATH = re.compile(r'^(\w+)\.label_path\s*=\s*' + STR + r'$')
P_APPEND_LINE = re.compile(r'^(\w+)->append_line\(\s*(\w+)\s*\)$')
P_WIDGET = re.compile(r'^create_line_with_widget\(\s*(\w+)\.get\(\)\s*,\s*' + STR + r'\s*,\s*' + STR + r'\s*,', re.S)
P_SEPARATOR = re.compile(r'^(\w+)->append_separator\(\s*\)$')
P_HIDE_LABELS = re.compile(r'^(\w+)->hide_labels\(\s*\)$')

# Option hints the client uses for layout; other `option.opt.*` assignments are behaviour.
LAYOUT_HINTS = {"full_width", "is_code", "multiline", "height", "width"}


def split_args(text: str) -> List[str]:
    """Split a call's arguments at the commas outside brackets and strings."""
    args, depth, start, i = [], 0, 0, 0
    while i < len(text):
        c = text[i]
        if c == '"':
            j = i + 1
            while j < len(text) and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            i = j
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == "," and depth == 0:
            args.append(text[start:i].strip())
            start = i + 1
        i += 1
    tail = text[start:].strip()
    if tail or args:
        args.append(tail)
    return [a for a in args if a]


def string_literals(text: str) -> List[str]:
    return [unescape(m) for m in re.findall(STR, text)]


def literal(text: str):
    text = text.strip()
    if text in ("true", "false"):
        return text == "true"
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    return text


def unescape(s: Optional[str]) -> Optional[str]:
    return None if s is None else json.loads('"' + s + '"')


class Scope:
    """The local variables of one function call."""

    def __init__(self):
        self.pages = {}    # variable -> page
        self.groups = {}   # variable -> option group
        self.options = {}  # Option variable -> option reference being built
        self.lines = {}    # Line variable -> line being built
        self.defs = {}     # ConfigOptionDef variable -> {"label", "tooltip"}
        self.ints = {}     # integer locals, for m_pages.insert() positions
        self.strings = {}  # string loop variables, while a loop over strings is unrolled
        self.string_lists = {}  # std::vector<std::string> locals
        self.returned = None


def printer_options(function: str):
    """Expand the ordered PublishablePrinterOption lists used by TabPrinter."""
    source = strip_comments((ROOT / "src/libslic3r/PublishSettings.cpp").read_text(encoding="utf-8"))
    match = re.search(rf"\b{re.escape(function)}\s*\(\s*\)\s*\{{\s*static const "
                      r"std::vector<PublishablePrinterOption> options\s*=\s*\{([^;]+)\};", source)
    entry = re.compile(r'\{\s*"([a-z0-9_]+)"\s*,\s*"([^"]+)"\s*\}\s*,?')
    if not match or not entry.search(match[1]) or entry.sub("", match[1]).strip():
        raise ExtractError(f"Cannot expand {function} in PublishSettings.cpp")
    return entry.findall(match[1])


class Interpreter:
    """Runs a tab's build functions over a model of the tab: the page list (m_pages) in order, and
    the pages, groups and lines the calls create. Both branches of every `if` are taken, so lines
    shown only in some cases are included, each with the conditions it sits under ("when")."""

    def __init__(self, source: str, overrides: dict):
        self.source = source
        self.ignore = [re.compile(p) for p in overrides.get("ignore", [])]
        self.follow = overrides.get("follow", {})
        self.index_names = overrides.get("index_variables", {})
        self.line_functions = overrides.get("line_functions", {})
        self.pages: List[dict] = []      # m_pages
        self.detached: List[dict] = []   # pages built with is_extruder_pages, not yet inserted
        self.conditions: List[str] = []
        self.range_vars = {}             # range-for variable -> the function it iterates
        self.depth = {}                  # id(page or group) -> number of conditions it was built under
        self.errors: List[str] = []
        self.scope = Scope()
        self.function = ""

    # -- driving ------------------------------------------------------------------------------

    def call(self, function: str):
        body, first_line = function_body(self.source, function)
        nodes, _ = parse_block(body, 0, first_line)
        outer_scope, outer_function = self.scope, self.function
        self.scope, self.function = Scope(), function
        self.walk(nodes)
        returned = self.scope.returned
        self.scope, self.function = outer_scope, outer_function
        return returned

    def finish(self) -> List[dict]:
        for page in self.detached:
            self.errors.append(f"page '{page['title']}' is built but never added to the tab")
        return self.pages

    def walk(self, nodes):
        for node in nodes:
            if isinstance(node, Stmt):
                self.statement(node)
                continue
            string_for = P_STRING_FOR.match(node.header)
            values = self.string_values(string_for[2]) if string_for else None
            if values is not None:
                for value in values:
                    self.scope.strings[string_for[1]] = value
                    self.walk(node.body)
                self.scope.strings.pop(string_for[1], None)
                continue
            range_for = P_RANGE_FOR.match(node.header)
            if range_for:
                self.range_vars[range_for[1]] = range_for[2]
            elif node.header:
                self.conditions.append(node.header)
            self.walk(node.body)
            if range_for:
                del self.range_vars[range_for[1]]
            elif node.header:
                self.conditions.pop()

    def error(self, stmt: Stmt, message: str):
        self.errors.append(f"{self.function}:{stmt.line}: {message}: {stmt.text[:200]}")

    def when(self, item: dict, container: Optional[dict] = None) -> dict:
        """Record the conditions `item` is built under, beyond those of its container."""
        depth = self.depth.get(id(container), 0) if container is not None else 0
        if len(self.conditions) > depth:
            item["when"] = list(self.conditions[depth:])
        self.depth[id(item)] = len(self.conditions)
        return item

    def index(self, text: Optional[str]):
        """An option index: an int literal, or what an index variable means (index_variables)."""
        if text is None:
            return None
        if re.fullmatch(r"-?\d+", text):
            return int(text)
        return self.index_names.get(text, text)

    def string_values(self, text: str) -> Optional[List[str]]:
        """The strings a loop runs over: a std::vector<std::string> local or a braced list."""
        text = text.strip()
        if text in self.scope.string_lists:
            return self.scope.string_lists[text]
        if text.startswith("{") and text.endswith("}"):
            return string_literals(text)
        return None

    def string(self, expr: str) -> Optional[str]:
        """Evaluate "literal", a string loop variable, or a + of those."""
        parts = []
        for part in re.split(r'\s*\+\s*(?=(?:[^"]*"[^"]*")*[^"]*$)', expr.strip()):
            if m := re.fullmatch(STR, part):
                parts.append(unescape(m[1]))
            elif part in self.scope.strings:
                parts.append(self.scope.strings[part])
            else:
                return None
        return "".join(parts)

    def line_text(self, expr: str) -> dict:
        """A Line's label or tooltip argument: {"text": …} or {"option": key} for an option's own."""
        expr = expr.strip()
        if m := re.fullmatch(TR, expr):
            return {"text": unescape(m[1])}
        if m := re.fullmatch(r'L?' + STR, expr):
            return {"text": unescape(m[1])}
        if (m := re.fullmatch(r'(\w+)\.(label|tooltip)', expr)) and m[1] in self.scope.defs:
            return {"text": self.scope.defs[m[1]][m[2]]}
        if m := re.fullmatch(r'\w+->get_option\(\s*' + STR + r'\s*(?:,\s*[\w.]+)?\s*\)\.opt\.(tooltip|label|full_label)', expr):
            return {"option": m[1], "field": m[2]}
        return {"unknown": expr}

    def line_function(self, stmt: Stmt, name: str, args: List[str]):
        """A call of a helper that builds one line (append_option_line(…)), described in the overrides."""
        spec = self.line_functions[name]
        params = spec["params"]
        if len(args) != len(params):
            return self.error(stmt, f"{name}() takes {len(params)} arguments in the overrides, got {len(args)}")
        bound = dict(zip(params, args))
        group_var = bound.get("group", spec.get("group_var"))
        key = self.string(bound["key"])
        if key is None:
            return self.error(stmt, f"cannot evaluate the option key '{bound['key']}'")
        wiki = self.string(bound["wiki"]) if "wiki" in bound else None
        if g := self.group(group_var, stmt):
            self.add_line(g, [self.option_ref(key, self.index(bound.get("index")))], wiki, **spec.get("line", {}))

    def group(self, var: str, stmt: Stmt) -> Optional[dict]:
        g = self.scope.groups.get(var)
        if g is None:
            self.error(stmt, f"option group '{var}' used before it is created")
        return g

    @staticmethod
    def option_ref(key: str, index=None, hints: Optional[dict] = None, gui_only=False) -> dict:
        ref = {"key": key}
        if index is not None:
            ref["index"] = index
        if hints:
            ref["hints"] = dict(hints)
        if gui_only:
            ref["gui_only"] = True
        return ref

    def add_line(self, group: dict, options: List[dict], wiki: Optional[str] = None, **extra) -> dict:
        entry = {"options": options}
        if wiki:
            entry["wiki"] = wiki
        entry.update({k: v for k, v in extra.items() if v})
        group["lines"].append(self.when(entry, group))
        return entry

    # -- statements ---------------------------------------------------------------------------

    def statement(self, stmt: Stmt):
        t, sc = stmt.text, self.scope
        if m := P_PAGE.match(t):
            page = self.when({"title": unescape(m[2]), "icon": m[3], "groups": []})
            sc.pages[m[1]] = page
            (self.detached if m[4] == "true" else self.pages).append(page)
        elif m := P_GROUP.match(t):
            page = sc.pages.get(m[2])
            if page is None:
                return self.error(stmt, f"page '{m[2]}' used before it is created")
            group = self.when({"title": unescape(m[3] if m[3] is not None else m[4]), "icon": m[5] or "", "lines": []}, page)
            page["groups"].append(group)
            sc.groups[m[1]] = group
        elif m := P_SINGLE_KEY.match(t):
            if g := self.group(m[1], stmt):
                self.add_line(g, [self.option_ref(m[2], self.index(m[4]))], m[3])
        elif m := P_SINGLE_VAR.match(t):
            if (opt := sc.options.get(m[2])) is None:
                return self.error(stmt, f"option '{m[2]}' used before it is created")
            if g := self.group(m[1], stmt):
                self.add_line(g, [dict(opt)], m[3])
        elif m := P_RANGE_LINE.match(t):
            if m[2] not in self.range_vars:
                return self.error(stmt, f"'{m[2]}' is not a range-for variable")
            if g := self.group(m[1], stmt):
                for key, wiki in printer_options(self.range_vars[m[2]]):
                    self.add_line(g, [self.option_ref(key, self.index(m[3]))], wiki)
        elif m := P_GET_OPTION.match(t):
            sc.options[m[1]] = self.option_ref(m[3], self.index(m[4]))
        elif m := P_OPTION_CTOR.match(t):
            sc.options[m[1]] = self.option_ref(m[2], gui_only=True)
        elif m := P_OPT_HINT.match(t):
            value = literal(m[3])
            # Hints computed at run time (a call, a constant) mean nothing to the client.
            if m[2] in LAYOUT_HINTS and m[1] in sc.options and not isinstance(value, str):
                sc.options[m[1]].setdefault("hints", {})[m[2]] = value
        elif m := P_DEF_DECL.match(t):
            sc.defs[m[1]] = {"label": "", "tooltip": ""}
        elif (m := P_DEF_FIELD.match(t)) and m[1] in sc.defs:
            sc.defs[m[1]][m[2]] = unescape(m[3])
        elif m := P_LINE_NEW.match(t):
            args = split_args(m[2])
            label = self.line_text(args[0]) if args else {"text": ""}
            tooltip = self.line_text(args[1]) if len(args) > 1 else {"text": ""}
            for part in (label, tooltip):
                if "unknown" in part:
                    return self.error(stmt, f"cannot read the line text '{part['unknown']}'")
            sc.lines[m[1]] = {"label": label, "tooltip": tooltip, "options": [], "wiki": None, "widget": False, "full_width": False}
        elif m := P_LINE_OPTION.match(t):
            if m[1] not in sc.lines:
                return self.error(stmt, f"line '{m[1]}' used before it is created")
            sc.lines[m[1]]["options"].append(self.option_ref(m[3], self.index(m[4])))
        elif m := P_LINE_OPTION_CTOR.match(t):
            if m[1] not in sc.lines:
                return self.error(stmt, f"line '{m[1]}' used before it is created")
            sc.lines[m[1]]["options"].append(self.option_ref(m[2], gui_only=True))
        elif m := P_LINE_OPTION_VAR.match(t):
            if m[1] not in sc.lines or m[2] not in sc.options:
                return self.error(stmt, "unknown line or option")
            sc.lines[m[1]]["options"].append(dict(sc.options[m[2]]))
        elif (m := P_LINE_PATH.match(t)) and m[1] in sc.lines:
            sc.lines[m[1]]["wiki"] = m[2]
        elif (m := P_LINE_WIDGET.match(t)) and m[1] in sc.lines:
            sc.lines[m[1]]["widget"] = True
        elif (m := P_LINE_HINT.match(t)) and m[1] in sc.lines:
            sc.lines[m[1]]["full_width"] = literal(m[3]) not in (0, False)
        elif m := P_APPEND_LINE.match(t):
            line = sc.lines.get(m[2])
            if line is None:
                return self.error(stmt, f"line '{m[2]}' appended before it is created")
            if g := self.group(m[1], stmt):
                label, tooltip = line["label"], line["tooltip"]
                # A line drawn by a custom widget is named by its label; see "widgets" in the overrides.
                self.add_line(g, list(line["options"]), line["wiki"],
                              label=label.get("text"), label_option=label.get("option"),
                              tooltip=tooltip.get("text"), tooltip_option=tooltip.get("option"),
                              widget=("line:" + label.get("text", "")) if line["widget"] else None,
                              full_width=line["full_width"])
        elif m := P_WIDGET.match(t):
            if g := self.group(m[1], stmt):
                self.add_line(g, [self.option_ref(m[2])], m[3], widget=m[2])
        elif m := P_SEPARATOR.match(t):
            if g := self.group(m[1], stmt):
                g["lines"].append(self.when({"separator": True}, g))
        elif m := P_HIDE_LABELS.match(t):
            if g := self.group(m[1], stmt):
                g["hide_labels"] = True
        elif m := P_STRING_LIST.match(t):
            sc.string_lists[m[1]] = string_literals(m[2])
        elif (m := P_FREE_CALL.match(t)) and m[1] in self.line_functions:
            self.line_function(stmt, m[1], split_args(m[2]))
        elif m := P_INT_DECL.match(t):
            sc.ints[m[1]] = int(m[2])
        elif (m := P_INT_INC.match(t)) and m[1] in sc.ints:
            sc.ints[m[1]] += 1
        elif m := P_PAGES_INSERT.match(t):
            self.insert_page(stmt, m[1], m[2], m[3], m[4])
        elif (m := P_CALL.match(t)) and m[2] in self.follow:
            returned = self.call(self.follow[m[2]])
            if m[1]:
                if returned is None:
                    return self.error(stmt, f"{m[2]}() returns no page")
                sc.pages[m[1]] = returned
        elif (m := P_RETURN.match(t)) and m[1] in sc.pages:
            sc.returned = sc.pages[m[1]]
        elif any(p.search(t) for p in self.ignore):
            pass
        else:
            self.error(stmt, "unrecognised statement")

    def insert_page(self, stmt: Stmt, anchor: str, sign: str, offset: str, var: str):
        page = self.scope.pages.get(var)
        if page is None:
            return self.error(stmt, f"page '{var}' inserted before it is created")
        if re.fullmatch(r"\d+", offset):
            n = int(offset)
        elif offset in self.scope.ints:
            n = self.scope.ints[offset]
        else:
            return self.error(stmt, f"cannot tell the value of '{offset}'")
        position = n if anchor == "begin" else len(self.pages) - n
        if not (sign == "+") == (anchor == "begin"):
            return self.error(stmt, "unexpected m_pages.insert() position")
        if page in self.detached:
            self.detached.remove(page)
        elif page in self.pages:
            self.pages.remove(page)
        self.pages.insert(max(0, min(position, len(self.pages))), page)


def check_widgets(tabs: dict, overrides: dict) -> List[str]:
    """Every widget line names a custom editor the client has to provide itself. The overrides
    describe the known ones, so a new one upstream is reported."""
    known = set(overrides.get("widgets", {}))
    errors = []
    for tab_name, tab in tabs.items():
        for page in tab["pages"]:
            for group in page["groups"]:
                for line in group["lines"]:
                    if "widget" in line and line["widget"] not in known:
                        errors.append(f"{tab_name} / {page['title']} / {group['title']}: unknown widget '{line['widget']}': "
                                      "describe it under \"widgets\" in tab_layout_overrides.json")
    return errors


def check_keys(layout: dict, schema: dict) -> List[str]:
    """Every option the layout names must be a setting in the config schema (webui/protocol/config-schema.md),
    except the GUI-only stand-ins the desktop draws (extruders_count, …)."""
    known = schema["options"]
    errors = []
    for tab_name, tab in layout["tabs"].items():
        for page in tab["pages"]:
            for group in page["groups"]:
                for line in group["lines"]:
                    for option in line.get("options", []):
                        if not option.get("gui_only") and option["key"] not in known:
                            errors.append(f"{tab_name} / {page['title']} / {group['title']}: '{option['key']}' is not a setting")
    return errors


def extract(source_text: str, overrides: dict, tab_functions: Optional[dict] = None) -> dict:
    source = strip_preprocessor(strip_comments(source_text))
    tabs = {}
    errors = []
    for tab, functions in (tab_functions or TABS).items():
        interp = Interpreter(source, overrides)
        for function in functions:
            interp.call(function)
        pages = interp.finish()
        errors += interp.errors
        tabs[tab] = {"functions": functions, "pages": pages}
    errors += check_widgets(tabs, overrides)
    if errors:
        raise ExtractError("\n".join(errors))
    return {"format": FORMAT, "source": "src/slic3r/GUI/Tab.cpp", "widgets": overrides.get("widgets", {}), "tabs": tabs}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--overrides", type=Path, default=DEFAULT_OVERRIDES)
    parser.add_argument("--schema", type=Path, help="config-schema.json from schema_dump: check every option key against it")
    parser.add_argument("--output", type=Path, help="write here instead of stdout")
    args = parser.parse_args(argv)
    try:
        layout = extract(args.source.read_text(encoding="utf-8"), json.loads(args.overrides.read_text(encoding="utf-8")))
        if args.schema:
            if errors := check_keys(layout, json.loads(args.schema.read_text(encoding="utf-8"))):
                raise ExtractError("\n".join(errors))
    except ExtractError as ex:
        print(f"tab_layout_extract: {args.source}:\n{ex}", file=sys.stderr)
        return 1
    text = json.dumps(layout, indent=1, ensure_ascii=False) + "\n"
    if args.output:
        args.output.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
