# HTTP and WebSocket API

The web UI, CLI and VS Code extension all use this API. Authenticate with `Authorization: Bearer <token>` (get a token from `POST /api/auth/login`; pass `"kind":"pat"` for a long-lived token) or with the `tf_session` cookie the login also sets. In single-user mode (`TEXFORGE_AUTH=off`) no authentication is needed.

All request and response bodies are JSON. Mutating requests must send `Content-Type: application/json`. Errors: `{"error": "message"}` with a suitable status (400, 401, 403, 404, 409, 413, 415, 429, 503).

## File entries
```json
{ "path": "chapters/intro.tex", "text": "\\chapter{Intro}" }
{ "path": "img/logo.png", "base64": "iVBORw0KGgo..." }
```
Paths are relative, use `/`, no `..`. In restricted (local) mode `latexmkrc` files are refused.

## Public
| Route | |
|---|---|
| `GET /api/health` | `{ok, name, version}` |
| `GET /api/config` | version, auth mode, engines, compiler, limits |
| `GET /api/templates`, `GET /api/templates/:id` | built-in and extra templates |
| `GET /api/auth/status` | `{auth, signupOpen, user}` |
| `POST /api/auth/register`, `POST /api/auth/login` | body `{username, password, kind?, label?}` -> `{user, token}` |
| `POST /api/auth/logout` | revoke the current token |

## Projects (sign-in required)
| Route | Role | |
|---|---|---|
| `GET /api/projects` | any | your projects |
| `POST /api/projects` | any | body `{name, template?, files?}` |
| `GET /api/projects/:id` | viewer | details, members, file list (share links only for the owner) |
| `PATCH /api/projects/:id` | editor (name: owner) | `{name?, main?, engine?}` |
| `DELETE /api/projects/:id` | owner | |
| `POST /api/projects/:id/members` | owner | `{username, role: "editor"|"viewer"}` (also changes a role) |
| `DELETE /api/projects/:id/members/:userId` | owner, or yourself | |
| `POST /api/projects/:id/share` | owner | `{role}` -> `{token}`; link is `<server>/#join=<token>` |
| `DELETE /api/projects/:id/share/:token` | owner | revoke |
| `POST /api/share/join` | any | `{token}` -> project |

## Files
| Route | Role | |
|---|---|---|
| `GET /api/projects/:id/files` | viewer | `[{path, size, text}]` |
| `GET /api/projects/:id/file?path=` | viewer | file entry (live text if the file is open) |
| `PUT /api/projects/:id/file` | editor | file entry; text for an open document is merged by OT |
| `POST /api/projects/:id/import` | editor | `{files: [...]}` |
| `POST /api/projects/:id/rename` | editor | `{from, to}` |
| `DELETE /api/projects/:id/file?path=` | editor | |
| `GET /api/projects/:id/export` | viewer | `{name, main, engine, files: [...]}` |

## Import, export, copy, maintenance
| Route | Role | |
|---|---|---|
| `POST /api/projects/import-zip?name=` | any | raw `.zip` body (`Content-Type: application/zip`) -> new project with main file and engine detected; `{..., imported, skipped}` |
| `POST /api/projects/:id/import-zip` | editor | raw zip merged into the project |
| `GET /api/projects/:id/archive.zip` | viewer | sources as a zip (includes live edits) |
| `GET /api/projects/:id/build/outputs.zip` | viewer | pdf, log, aux, bbl... of the latest build |
| `POST /api/projects/:id/copy` | viewer | `{name?}` -> your own copy |
| `POST /api/projects/:id/compile/cancel` | viewer | stop a running or waiting compile -> `{stopped}` |
| `POST /api/projects/:id/clear-cache` | editor | delete the build folder |
| `GET /api/projects/:id/build/pages` | viewer | render the latest PDF to page images -> `{count}` (needs `pdftoppm`; included in the compiler image) |
| `GET /api/projects/:id/build/page/N.png` | viewer | page N as a PNG |

## Compile
`POST /api/projects/:id/compile` (viewer or above), optional body `{main, engine}`:
```json
{ "ok": true, "hasPdf": true, "main": "main.tex", "engine": "pdflatex", "timedOut": false, "durationMs": 2100,
  "diagnostics": [ { "severity": "error", "file": "main.tex", "line": 12, "message": "Undefined control sequence.",
                     "context": "\\foo", "hint": "...", "count": 1 } ],
  "log": "raw latex log", "pdfUrl": "/api/projects/ID/build/pdf?v=...", "at": "2026-..." }
```
HTTP 200 even when LaTeX fails; check `ok`. `GET /api/projects/:id/build/pdf` and `/build/log` return the latest build.

`POST /api/compile` compiles an uploaded file list without saving a project: `{files, main?, engine?, shellEscape?}` -> same result with `pdfUrl: "/api/jobs/<id>/pdf"` (available 15 minutes, only to the same user).

## WebSocket `/ws`
Browsers send the session cookie; other clients send `{"t":"auth","token":"..."}` first. Cross-site origins are refused.

Client -> server:
| Message | |
|---|---|
| `{t:"auth", token}` | authenticate |
| `{t:"join", project}` | join a project room (checks your role) |
| `{t:"open", path}` | start live editing a text file -> `doc` |
| `{t:"close", path}` | stop |
| `{t:"op", path, version, op}` | send an edit based on `version` (editors only) |
| `{t:"presence", path, anchor, head}` | your cursor/selection (offsets) |

Server -> client: `hello`, `joined {conn, role, users}`, `doc {path, version, text}`, `ack {path, version}`, `op {path, version, op, conn}`, `resync {path, version, text}`, `doc-closed`, `open-failed`, `presence`, `user-joined`, `user-left`, `tree {event, path, to?}`, `project`, `compiled`, `project-deleted`, `error`.

An `op` is an array of `{i: "text", p: offset}` (insert) or `{d: "deleted text", p: offset}` (delete) components applied in order (the ShareJS *text0* format). Clients keep one operation in flight and transform incoming operations against it; `src/core/ot.js` is a complete reference implementation usable in Node and in the browser (`createSession`).
