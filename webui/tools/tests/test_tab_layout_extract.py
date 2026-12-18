"""Tests of tab_layout_extract.py. Run: python3 -m unittest discover -s webui/tools/tests"""

import json
import re
import sys
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1]
ROOT = TOOLS.parents[1]
sys.path.insert(0, str(TOOLS))

import tab_layout_extract as tle  # noqa: E402

OVERRIDES = json.loads((TOOLS / "tab_layout_overrides.json").read_text(encoding="utf-8"))


def extract_snippet(body: str, overrides=None, extra: str = ""):
    """Extract a one-tab layout from `void TabTest::build() { body }` plus `extra` source."""
    source = "void TabTest::build()\n{\n" + body + "\n}\n" + extra
    return tle.extract(source, overrides or {"widgets": {}}, {"test": ["TabTest::build"]})["tabs"]["test"]["pages"]


def all_lines(layout):
    for tab in layout["tabs"].values():
        for page in tab["pages"]:
            for group in page["groups"]:
                yield from group["lines"]


class RealTabCpp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = tle.extract(tle.DEFAULT_SOURCE.read_text(encoding="utf-8"), OVERRIDES)

    def test_every_tab_has_pages(self):
        for name in ("print", "filament", "printer", "plate"):
            self.assertTrue(self.layout["tabs"][name]["pages"], name)

    def test_the_print_tab_starts_with_layer_height(self):
        first = self.layout["tabs"]["print"]["pages"][0]
        self.assertEqual(first["title"], "Quality")
        self.assertEqual(first["groups"][0]["title"], "Layer height")
        self.assertEqual(first["groups"][0]["lines"][0]["options"][0]["key"], "layer_height")

    def test_printer_pages_follow_the_desktop_order(self):
        # The Multimaterial, Extruder and Motion ability pages are inserted at computed positions.
        titles = [p["title"] for p in self.layout["tabs"]["printer"]["pages"]]
        self.assertEqual(titles, ["Basic information", "Machine G-code", "Multimaterial", "Extruder", "Motion ability", "Notes"])

    def test_every_option_key_looks_like_a_setting(self):
        # The full check is against the generated schema (--schema, run in CI): several keys are
        # defined in loops in PrintConfig.cpp, so the source alone cannot list them.
        keys = {o["key"] for line in all_lines(self.layout) for o in line.get("options", [])}
        self.assertTrue(keys)
        self.assertEqual([k for k in keys if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", k)], [])

    def test_extruder_lists_expand_to_indexed_settings(self):
        page = next(p for p in self.layout["tabs"]["printer"]["pages"] if p["title"] == "Extruder")
        for title, count, first, last in [
            ("Retraction", 10, "retraction_length", "retract_after_wipe"),
            ("Z-Hop", 6, "retract_lift_enforce", "retract_lift_below"),
        ]:
            lines = next(g["lines"] for g in page["groups"] if g["title"] == title)
            self.assertEqual(len(lines), count)
            self.assertEqual(lines[0]["options"][0]["key"], first)
            self.assertEqual(lines[-1]["options"][0]["key"], last)
            for line in lines:
                self.assertEqual(line["options"][0]["index"], "extruder")
                self.assertTrue(line["wiki"].startswith("printer_extruder_"))

    def test_unknown_printer_list_stops_extraction(self):
        with self.assertRaises(tle.ExtractError):
            tle.printer_options("unrecognized_extruder_list")

    def test_every_widget_is_described(self):
        widgets = {line["widget"] for line in all_lines(self.layout) if "widget" in line}
        self.assertTrue(widgets)
        self.assertTrue(widgets <= set(self.layout["widgets"]))


class Constructs(unittest.TestCase):
    def test_pages_groups_and_single_option_lines(self):
        pages = extract_snippet('''
            auto page = add_options_page(L("Quality"), "icon_q");
            auto optgroup = page->new_optgroup(L("Layer height"), L"param_layer_height");
            optgroup->append_single_option_line("layer_height", "wiki#lh");
            optgroup->append_single_option_line("wall_loops", "", 0);
            optgroup = page->new_optgroup("");
            optgroup->append_single_option_line("seam_gap");''')
        self.assertEqual(pages[0]["title"], "Quality")
        self.assertEqual(pages[0]["icon"], "icon_q")
        lh, plain = pages[0]["groups"]
        self.assertEqual(lh["icon"], "param_layer_height")
        self.assertEqual(lh["lines"][0], {"options": [{"key": "layer_height"}], "wiki": "wiki#lh"})
        self.assertEqual(lh["lines"][1], {"options": [{"key": "wall_loops", "index": 0}]})
        self.assertEqual(plain["title"], "")

    def test_a_multi_option_line_keeps_its_label_and_option_order(self):
        pages = extract_snippet('''
            auto page = add_options_page(L("Speed"), "");
            auto optgroup = page->new_optgroup(L("Overhang"));
            Line line = { L("Overhang " "speed"), optgroup->get_option("a_speed", 0).opt.tooltip };
            line.label_path = "wiki#o";
            line.append_option(optgroup->get_option("a_speed", 0));
            line.append_option(optgroup->get_option("b_speed", 0));
            optgroup->append_line(line);''')
        line = pages[0]["groups"][0]["lines"][0]
        self.assertEqual(line["label"], "Overhang speed")
        self.assertEqual(line["tooltip_option"], "a_speed")
        self.assertEqual([o["key"] for o in line["options"]], ["a_speed", "b_speed"])
        self.assertEqual(line["wiki"], "wiki#o")

    def test_option_hints_follow_the_option_into_its_line(self):
        pages = extract_snippet('''
            auto page = add_options_page(L("Others"), "");
            auto optgroup = page->new_optgroup(L("G-code"));
            Option option = optgroup->get_option("post_process");
            option.opt.full_width = true;
            option.opt.height = 15;
            option.opt.width = Field::def_width_wider();
            optgroup->append_single_option_line(option);''')
        option = pages[0]["groups"][0]["lines"][0]["options"][0]
        self.assertEqual(option["hints"], {"full_width": True, "height": 15})

    def test_comments_and_dead_preprocessor_code_are_skipped(self):
        pages = extract_snippet('''
            auto page = add_options_page(L("P"), "");
            auto optgroup = page->new_optgroup(L("G"));
            // optgroup->append_single_option_line("commented");
            /* optgroup->append_single_option_line("block_commented"); */
        #if 0
            optgroup->append_single_option_line("dead");
        #else
            optgroup->append_single_option_line("live");
        #endif''')
        self.assertEqual([l["options"][0]["key"] for l in pages[0]["groups"][0]["lines"]], ["live"])

    def test_conditions_are_recorded_once_on_the_outermost_item(self):
        pages = extract_snippet('''
            if (show_page) {
                auto page = add_options_page(L("P"), "");
                auto optgroup = page->new_optgroup(L("G"));
                optgroup->append_single_option_line("a");
                if (flag)
                    optgroup->append_single_option_line("b");
            }''')
        page = pages[0]
        self.assertEqual(page["when"], ["if (show_page)"])
        self.assertNotIn("when", page["groups"][0])
        a, b = page["groups"][0]["lines"]
        self.assertNotIn("when", a)
        self.assertEqual(b["when"], ["if (flag)"])

    def test_inserted_pages_take_their_computed_place(self):
        pages = extract_snippet('''
            auto first = add_options_page(L("First"), "");
            auto last = add_options_page(L("Last"), "");
            size_t n = 0;
            n++;
            auto middle = add_options_page(L("Middle"), "", true);
            m_pages.insert(m_pages.begin() + n, middle);''')
        self.assertEqual([p["title"] for p in pages], ["First", "Middle", "Last"])

    def test_loops_over_strings_are_unrolled_and_helpers_expanded(self):
        overrides = {"widgets": {}, "line_functions": {
            "append_option_line": {"params": ["group", "key", "wiki"], "line": {"label_from": "full_label"}}}}
        pages = extract_snippet('''
            auto page = add_options_page(L("Motion"), "");
            const std::vector<std::string> axes{ "x", "y" };
            auto optgroup = page->new_optgroup(L("Acceleration"));
            for (const std::string &axis : axes) {
                append_option_line(optgroup, "machine_max_acceleration_" + axis, "wiki");
            }''', overrides)
        lines = pages[0]["groups"][0]["lines"]
        self.assertEqual([l["options"][0]["key"] for l in lines], ["machine_max_acceleration_x", "machine_max_acceleration_y"])
        self.assertEqual(lines[0]["label_from"], "full_label")

    def test_a_helper_that_returns_a_page_is_followed(self):
        overrides = {"widgets": {}, "follow": {"build_extra": "TabTest::build_extra"}}
        pages = extract_snippet('''
            auto page = build_extra();
            m_pages.insert(m_pages.begin() + 0, page);''', overrides, extra='''
            PageShp TabTest::build_extra()
            {
                auto page = add_options_page(L("Extra"), "", true);
                return page;
            }''')
        self.assertEqual([p["title"] for p in pages], ["Extra"])


class Failures(unittest.TestCase):
    def test_keys_missing_from_the_schema_are_reported(self):
        layout = {"tabs": {"test": {"pages": extract_snippet('''
            auto page = add_options_page(L("P"), "");
            auto optgroup = page->new_optgroup(L("G"));
            optgroup->append_single_option_line("layer_height");
            optgroup->append_single_option_line("no_such_option");
            Option option(def, "extruders_count");
            optgroup->append_single_option_line(option);''')}}}
        errors = tle.check_keys(layout, {"options": {"layer_height": {}}})
        self.assertEqual(errors, ["test / P / G: 'no_such_option' is not a setting"])

    def test_an_unrecognised_statement_is_reported_with_its_line(self):
        with self.assertRaises(tle.ExtractError) as caught:
            extract_snippet('''
                auto page = add_options_page(L("P"), "");
                page->do_something_new(42);''')
        self.assertIn("TabTest::build:5: unrecognised statement: page->do_something_new(42)", str(caught.exception))

    def test_an_undescribed_widget_is_reported(self):
        with self.assertRaises(tle.ExtractError) as caught:
            extract_snippet('''
                auto page = add_options_page(L("P"), "");
                auto optgroup = page->new_optgroup(L("G"));
                create_line_with_widget(optgroup.get(), "bed_shape", "wiki", [this](wxWindow* parent) { return nullptr; });''')
        self.assertIn("unknown widget 'bed_shape'", str(caught.exception))

    def test_a_page_that_is_never_added_is_reported(self):
        with self.assertRaises(tle.ExtractError) as caught:
            extract_snippet('auto page = add_options_page(L("Lost"), "", true);')
        self.assertIn("page 'Lost' is built but never added", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
