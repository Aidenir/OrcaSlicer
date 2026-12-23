# Web client

The browser client of the OrcaSlicer web UI: Vite, React and TypeScript. State lives in Zustand
stores; data from `orca-server` goes through TanStack Query and a typed client generated from
[`../protocol/openapi.yaml`](../protocol/openapi.yaml).

## Develop

Node 22.12 or later and Python 3 (for the catalog converter in `../tools`).

```bash
npm install
npm run dev
```

`npm run dev` first runs `npm run generate`, then serves the client on
<http://localhost:5173>, forwarding `/api` to an `orca-server` on `127.0.0.1:8080` (set
`ORCA_SERVER` to use another). Without a server the shell still opens and shows it as offline.

| Script                           | What                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run generate`               | Everything generated from the desktop's sources, all git-ignored: `gen:api` (`src/api/schema.gen.ts` from `openapi.yaml`), `gen:i18n` (`public/locales/` from the `.po` catalogs), `gen:theme` (`src/ui/tokens.gen.css`), `gen:icons` (`public/icons/` and `src/ui/icons.gen.ts`), `gen:fonts` (`public/fonts/`) and `gen:layout` (`src/settings/tab-layout.gen.json`, the settings pages from `Tab.cpp`). `dev`, `build` and `typecheck` run what they need. |
| `npm run build`                  | Type check, then the production build in `dist/`. `orca-server --www webui/client/dist` serves it.                                                                                                                                                                                                                                                                                                                                                            |
| `npm run lint`, `npm run format` | ESLint and Prettier.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `npm test`                       | Unit tests (Vitest, `src/**/*.test.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `npm run build:vgcode`           | Rebuilds the WebAssembly viewer in `src/preview/vgcode/` with Emscripten (`webui/wasm/vgcode/README.md`).                                                                                                                                                                                                                                                                                                                                                     |
| `npm run e2e`                    | Playwright tests in `e2e/`, against the dev server with the API mocked. Run `npx playwright install chromium` once first.                                                                                                                                                                                                                                                                                                                                     |

## Layout

| Path                          | What                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/`                    | The shell: top bar with the main tabs, status bar, routing (`/prepare`, `/preview`, …), theme preference.                                                                                                                                                                                                                                                               |
| `src/ui/`                     | Design system. `theme.css`: the desktop's colours as `--orca-*` variables (light and dark, picked by `data-theme` on `<html>`), its fonts, and text sizes named as its `Label::Body_N` fonts. `<Icon name>`: one of the desktop's icons, coloured for the theme as the desktop colours it.                                                                              |
| `src/api/`                    | The generated API types, the typed client and its queries; the server's event stream (`events.ts`, [events.md](../protocol/events.md)) and the stores that follow it, such as the jobs (`jobs.ts`).                                                                                                                                                                     |
| `src/i18n/`                   | Translations ([`../protocol/i18n.md`](../protocol/i18n.md)): `t(msgid)`, `tc(context, msgid)`, `tn(singular, plural, n)`, as the desktop's `_L`, `_L_CONTEXT` and `_L_PLURAL`.                                                                                                                                                                                          |
| `src/preview/`                | The Preview tab draws toolpaths and optional ghosted shells in one WebGL2 context with three.js and the [WebAssembly viewer](../wasm/vgcode/README.md). See `Legend.tsx` for views and time modes, `Sliders.tsx` for layers and moves, `LayerCodes.tsx` for pauses, custom G-code and filament changes, and `SequentialView.tsx` for the tool marker and G-code window. |
| `src/api/toolpathStream.ts`   | Downloads [OVGC chunks](../protocol/binary.md) for a single slice. The preview shows complete layers as they arrive. Encoded toolpaths are limited to 192 MiB on phones, tablets and low-memory browsers, and to 256 or 512 MiB elsewhere (`previewLimits`). The viewer also needs memory for decoded geometry and GPU buffers.                                         |
| `src/prepare/PrintDialog.tsx` | Reviews and submits the current slice or all printable plates to a [local print queue](../README.md#print-queue).                                                                                                                                                                                                                                                       |
| `src/scene/`                  | What the Prepare and Preview canvases share: the plates (`plates.ts`) and the camera (`camera.ts`), so switching tabs keeps the view.                                                                                                                                                                                                                                   |
| `e2e/`                        | Playwright tests; `e2e/fixtures/` holds a real slice's toolpaths.                                                                                                                                                                                                                                                                                                       |

## Look

`e2e/framing.spec.ts` needs real servers and is skipped without them. Build the client for a sub-path
(`ORCA_BASE=/sub/ npm run build`, or the image with `--build-arg ORCA_BASE=/sub/`), start two orca-servers
on it, one with `--allow-same-origin-framing` and one without, and run
`ORCA_FRAMING_URL=http://127.0.0.1:8081 ORCA_NOFRAMING_URL=http://127.0.0.1:8082 npx playwright test e2e/framing.spec.ts`.
It checks that the browser blocks a same-origin parent by default, allows it with the option, and blocks a parent on another port either way.

Colours, icons and fonts come from the desktop's sources, so the client follows the desktop when
upstream changes them:

- **Colours.** `webui/tools/theme_tokens.json` names the colours the client uses by their light-theme
  value; `theme_extract.py` finds each one's dark partner where the desktop keeps it
  (`StateColor.cpp`, `GUI_App::init_label_colours`). Use the `--orca-*` variables, never a literal
  colour; add a token for a colour the desktop uses that has none yet.
- **Icons.** `icons_build.py` copies `resources/images/*.svg` and reads the colour replacements
  `BitmapCache::load_svg` applies to them in each theme; `<Icon>` applies the same ones. The icon
  names are a TypeScript type, so a removed icon fails the type check.
- **Fonts.** HarmonyOS Sans SC, as the desktop; NanumGothic for Korean and Sarabun for Thai. The
  files are served unchanged from `resources/fonts`.

## Strings

The client looks messages up by the desktop's English msgids, so prefer a msgid the desktop already
has: it arrives translated. The same rules apply as in the desktop source (see `AGENTS.md`): one
msgid per sentence with placeholders, `tn` for counts, `tc` for words with more than one sense.
