"""Tests for theme_extract.py and icons_build.py. Run: python3 -m unittest discover -s webui/tools/tests"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import icons_build  # noqa: E402
import theme_extract  # noqa: E402

REPO = Path(__file__).resolve().parents[3]

STATE_COLOR = '''
static std::map<wxColour, wxColour> gDarkColors{
    {"#009688", "#00675b"}, // ORCA color
    //{"#F0F0F0", "#4C4C54"},
    {"#FFFFFF", "#2D2D31"}, // Window background
};
'''

GUI_APP = '''
void GUI_App::init_label_colours()
{
    bool is_dark_mode = dark_mode();
    m_color_label_sys      = is_dark_mode ? wxColour("#B2B3B5") : wxColour("#363636");
    m_color_selected_btn_bg = is_dark_mode ? wxColour(84, 84, 91)   : wxColour(206, 206, 206);
    m_color_label_default = wxSystemSettings::GetColour(wxSYS_COLOUR_WINDOWTEXT);
}
'''


class ThemeTest(unittest.TestCase):
    def test_tables(self):
        self.assertEqual(theme_extract.dark_colours(STATE_COLOR), {"#009688": "#00675b", "#ffffff": "#2d2d31"})
        self.assertEqual(theme_extract.label_colours(GUI_APP), {
            "m_color_label_sys": {"dark": "#b2b3b5", "light": "#363636"},
            "m_color_selected_btn_bg": {"dark": "#54545b", "light": "#cecece"},
        })

    def test_resolve(self):
        pairs = theme_extract.dark_colours(STATE_COLOR)
        labels = theme_extract.label_colours(GUI_APP)
        tokens = {
            "accent": {"light": "#009688"},
            "white": {"light": "#FFFFFF", "dark": "same"},
            "label-system": {"label_colour": "m_color_label_sys"},
        }
        self.assertEqual([t[:3] for t in theme_extract.resolve(tokens, pairs, labels)], [
            ("accent", "#009688", "#00675b"),
            ("white", "#ffffff", "#ffffff"),
            ("label-system", "#363636", "#b2b3b5"),
        ])

    def test_errors(self):
        pairs = theme_extract.dark_colours(STATE_COLOR)
        labels = theme_extract.label_colours(GUI_APP)
        for tokens in ({"x": {"light": "#123456"}},                 # no dark partner
                       {"x": {"label_colour": "m_color_gone"}},      # label colour removed upstream
                       {"Bad_Name": {"light": "#009688"}},
                       {"x": {}}):
            with self.subTest(tokens), self.assertRaises(theme_extract.ThemeError):
                theme_extract.resolve(tokens, pairs, labels)
        with self.assertRaises(theme_extract.ThemeError):
            theme_extract.dark_colours("nothing here")

    def test_real_sources(self):
        css = theme_extract.extract(REPO, REPO / "webui/tools/theme_tokens.json")
        self.assertIn("--orca-accent: #009688;", css)
        dark = css[css.index("[data-theme='dark']"):]
        self.assertIn("--orca-accent: #00675b;", dark)
        self.assertIn("--orca-window-bg: #2d2d31;", dark)


LOAD_SVG = r'''
wxBitmap* BitmapCache::load_svg(const std::string &bitmap_name, unsigned target_width)
{
    std::map<std::string, std::string> replaces;
    replaces["\"#0x00AE42\""] = "\"#009688\"";
    if (dark_mode) {
        replaces["\"#262E30\""] = "\"#EFEFF0\"";
        replaces["\"#009688\""] = "\"#00675b\""; // ORCA
        //replaces["\"#ACACAC\""] = "\"#54545A\"";
    } else {
        replaces["#949494"] = "#7C8282";
    }

    if (strstr(bitmap_name.c_str(), "toggle_on") != NULL && dark_mode) // ORCA
        replaces["#009688"] = "#00675b";

    if (!new_color.empty())
        replaces["\"#009688\""] = "\"" + new_color + "\"";

    NSVGimage *image = nsvgParseFromFileWithReplace(Slic3r::var(bitmap_name + ".svg").c_str(), "px", 96.0f, replaces);
}
'''


class IconsTest(unittest.TestCase):
    def test_tables_in_application_order(self):
        tables = icons_build.replacement_tables(LOAD_SVG)
        self.assertEqual(tables["light"], [('"#0x00AE42"', '"#009688"'), ("#949494", "#7C8282")])
        self.assertEqual(tables["dark"], [('"#009688"', '"#00675b"'), ('"#0x00AE42"', '"#009688"'),
                                          ('"#262E30"', '"#EFEFF0"')])
        self.assertEqual(tables["darkToggleOn"], tables["dark"] + [("#009688", "#00675b")])

    def test_changed_shape_fails(self):
        for broken in (LOAD_SVG.replace("if (dark_mode)", "if (is_dark)"),
                       LOAD_SVG.replace("} else {", "}\n    {"),
                       LOAD_SVG.replace('"toggle_on"', '"toggle_off"'),
                       LOAD_SVG.replace("if (!new_color.empty())", "replaces[\"a\"] = \"b\";\n    if (!new_color.empty())"),
                       LOAD_SVG.replace("load_svg", "load_svg_v2")):
            with self.subTest(broken=broken[:0]), self.assertRaises(icons_build.IconError):
                icons_build.replacement_tables(broken)

    def test_real_sources(self):
        with tempfile.TemporaryDirectory() as out:
            names, tables = icons_build.build(REPO, Path(out) / "icons", Path(out) / "icons.gen.ts")
            self.assertIn("tab_3d_active", names)
            self.assertTrue((Path(out) / "icons" / "tab_3d_active.svg").is_file())
            self.assertIn(('"#262E30"', '"#EFEFF0"'), tables["dark"])
            module = (Path(out) / "icons.gen.ts").read_text(encoding="utf-8")
            self.assertIn('| "tab_3d_active"', module)
            self.assertIn(json.dumps(tables["light"][0][0]), module)


if __name__ == "__main__":
    unittest.main()
