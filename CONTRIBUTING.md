# Contributing to TexForge

Thanks for helping make LaTeX free for everyone.

## Setup
```bash
git clone <your fork>
cd texforge
npm test                 # no npm install needed: TexForge has zero runtime dependencies
npm start                # http://localhost:3000
```
You need Node 22+ (the tests use the built-in WebSocket client) and, for the compile tests, `latexmk` (TeX Live). Tests that need TeX are skipped if it is missing.

## Layout
| Path | What lives there |
|------|------------------|
| `src/core` | Shared logic: compile, log parser, templates, safe paths. Used by the server, CLI **and** VS Code extension |
| `src/server` | HTTP API, accounts, projects, live collaboration (WebSocket + OT), compile runner |
| `src/cli` | `texforge` command |
| `public` | Web UI (plain JS, no build step) |
| `test` | Unit, integration and fake-browser/fake-VS-Code tests |
| `extension` | VS Code extension (`lib/core` and `templates` are copies: run `npm run sync:extension`) |
| `templates` | Built-in templates (`template.json` + files) |

## The parity rule
Every feature lands in `src/core` first, then in the CLI, web UI and extension. If you can do it in one, you can do it in the others.

## Adding a template
Create `templates/<id>/` with a `template.json` and your files, then run `npm run sync:extension` and `npm test`. See `docs/templates.md`.

## Pull requests
- Keep the dependency count at zero unless there is a strong reason.
- Add or update a test for behaviour changes.
- Security-sensitive changes (paths, sandbox flags, env handling) need a test in `test/server.test.js`.
