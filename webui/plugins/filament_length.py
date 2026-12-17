# /// script
# requires-python = ">=3.12"
# [tool.orcaslicer.plugin]
# name = "Filament length"
# version = "1.0.0"
# ///
import math
import orca


class Calculator(orca.pages.PagesPluginCapabilityBase):
    def get_name(self):
        return "Filament length"

    def get_ui(self):
        return """<html lang="en"><body>
        <label>Weight (g) <input id="grams" type="number" value="1000" min="0"></label>
        <label>Density (g/cm³) <input id="density" type="number" value="1.24" min="0.01" step="0.01"></label>
        <label>Diameter (mm) <input id="diameter" type="number" value="1.75" min="0.01" step="0.01"></label>
        <button id="calculate">Calculate</button><output id="result"></output>
        <script>
        orca.onMessage(value => document.querySelector('#result').textContent = value);
        document.querySelector('#calculate').onclick = () => orca.postMessage(
          [...document.querySelectorAll('input')].map(input => input.valueAsNumber));
        </script></body></html>"""

    def on_message(self, data):
        grams, density, diameter = data
        if not all(isinstance(n, (float, int)) and 0 < n <= 100000 for n in data):
            self.post_message("Enter positive values.")
            return
        self.post_message(f"{grams / density / (math.pi * (diameter / 2) ** 2):.2f} m")


@orca.plugin
class FilamentLength(orca.base):
    def register_capabilities(self):
        orca.register_capability(Calculator)
