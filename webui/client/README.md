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

`npm run dev` first generates the API types and the catalogs, then serves the client on
<http://localhost:5173>, forwarding `/api` to an `orca-server` on `127.0.0.1:8080` (set
`ORCA_SERVER` to use another). Without a server the shell still opens and shows it as offline.

| Script                           | What                                                                                                                                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run generate`               | `gen:api` (`src/api/schema.gen.ts` from `openapi.yaml`) and `gen:i18n` (`public/locales/` from the `.po` catalogs). Both are git-ignored; `dev`, `build` and `typecheck` run what they need. |
| `npm run build`                  | Type check, then the production build in `dist/`. `orca-server --www webui/client/dist` serves it.                                                                                           |
| `npm run lint`, `npm run format` | ESLint and Prettier.                                                                                                                                                                         |
| `npm test`                       | Unit tests (Vitest, `src/**/*.test.ts`).                                                                                                                                                     |
| `npm run e2e`                    | Playwright tests in `e2e/`, against the dev server with the API mocked. Run `npx playwright install chromium` once first.                                                                    |

## Layout

| Path        | What                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/app/`  | The shell: top bar with the main tabs, status bar, routing (`/prepare`, `/preview`, …), theme preference.                                                                      |
| `src/ui/`   | Design system: the desktop's light and dark colours as CSS variables (`data-theme` on `<html>`).                                                                               |
| `src/api/`  | The generated API types, the typed client and its queries.                                                                                                                     |
| `src/i18n/` | Translations ([`../protocol/i18n.md`](../protocol/i18n.md)): `t(msgid)`, `tc(context, msgid)`, `tn(singular, plural, n)`, as the desktop's `_L`, `_L_CONTEXT` and `_L_PLURAL`. |
| `e2e/`      | Playwright tests.                                                                                                                                                              |

## Strings

The client looks messages up by the desktop's English msgids, so prefer a msgid the desktop already
has: it arrives translated. The same rules apply as in the desktop source (see `AGENTS.md`): one
msgid per sentence with placeholders, `tn` for counts, `tc` for words with more than one sense.
