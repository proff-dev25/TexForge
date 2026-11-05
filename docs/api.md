# HTTP API

The web UI, the CLI (`--server`) and the VS Code extension (server mode) all use this API. If `TEXFORGE_TOKEN` is set, send `Authorization: Bearer <token>` on every request except `/api/health`.

## File format
A project is a list of files. Text files use `text`; binary files (images, PDFs, fonts) use `base64`.
```json
{ "path": "chapters/intro.tex", "text": "\\chapter{Intro}" }
{ "path": "figures/plot.png", "base64": "iVBORw0KGgo..." }
```
Paths are relative, use `/`, and must not contain `..`. `latexmkrc` files are rejected.

## GET /api/health
`{"ok":true,"name":"texforge","version":"0.1.0"}`

## GET /api/config
Engines, limits, whether shell-escape is allowed, timeout, whether a token is required.

## GET /api/templates
`[{ "id", "name", "description", "main", "engine", "tags" }]`

## GET /api/templates/:id
`{ "meta": {...}, "files": [...] }`

## POST /api/compile
Request:
```json
{
  "files": [ { "path": "main.tex", "text": "..." } ],
  "main": "main.tex",
  "engine": "pdflatex",
  "shellEscape": false
}
```
`main` and `engine` are optional (auto-detected). Response (HTTP 200 even when LaTeX fails; check `ok`):
```json
{
  "jobId": "9f2c...",
  "ok": true,
  "hasPdf": true,
  "main": "main.tex",
  "engine": "pdflatex",
  "shellEscape": false,
  "timedOut": false,
  "durationMs": 2100,
  "diagnostics": [
    { "severity": "error", "file": "main.tex", "line": 12, "message": "Undefined control sequence.",
      "context": "\\foo", "hint": "A command is not defined...", "count": 1 }
  ],
  "log": "raw latex log",
  "pdfUrl": "/api/jobs/9f2c.../pdf",
  "expiresAt": "2026-11-05T12:15:00.000Z"
}
```
`severity` is `error`, `warning` or `info` (layout notes such as overfull boxes).

| Status | Meaning |
|--------|---------|
| 400 | Invalid project (bad path, forbidden file, unknown engine, too large) |
| 401 | Missing or wrong token |
| 413 | Request body too large |
| 429 | Rate limit exceeded (`Retry-After` header) |
| 503 | Queue full (`Retry-After` header) |

## GET /api/jobs/:id/pdf and /api/jobs/:id/log
Available until `expiresAt`. After that: 404.

## Example
```bash
curl -s -X POST http://localhost:3000/api/compile \
  -H 'Content-Type: application/json' \
  -d '{"files":[{"path":"main.tex","text":"\\documentclass{article}\\begin{document}Hi\\end{document}"}]}'
```
