# Architecture

```
 Browser (public/)      CLI (src/cli)      VS Code (extension/)
   HTTP + WebSocket       HTTP               HTTP + WebSocket + FileSystemProvider
         \                  |                   /
          v                 v                  v
   +---------------------------------------------------------------+
   | src/server                                                    |
   |  index.js   HTTP routes, auth checks, static files, upgrade   |
   |  auth.js    accounts, sessions, tokens                        |
   |  projects.js projects, roles, links, files on disk            |
   |  collab.js  DocStore (OT documents) + Hub (rooms, presence)   |
   |  ws.js      WebSocket server (RFC 6455)                       |
   |  runner.js  fair scheduler + docker/local compile             |
   +----------------------------+----------------------------------+
                                v
        src/core: paths | files | log parser | compile | templates | ot | wsclient
                                v
          per compile:  docker run --network none ... texforge-compiler latexmk ...
```

## One core, three front ends
`src/core` has no UI and no server code. The browser loads `ot.js` straight from it (`/ot.js`); the VS Code extension carries a copy in `extension/lib/core` (`npm run sync:extension`, checked in CI).

## Data model
```
data/
  users.json, sessions.json
  projects/<id>/meta.json     name, owner, members {userId: role}, share links, main, engine
  projects/<id>/files/        the project (real files on disk)
  projects/<id>/compile/      build folder, synchronised from files/ before each compile
```
Files are plain files, so you can inspect, back up or `git init` them.

## Live editing
The server keeps each open text file in memory as a `Doc {text, version, history}`. Edits arrive as OT operations (`src/core/ot.js`), are transformed against the history since the client's base version, applied, persisted (debounced, atomic write) and broadcast. HTTP writes and CLI pushes to an open file go through the same pipeline (`replaceText` computes a diff and applies it as an operation). Before compiling or exporting, open documents are flushed to disk.

## Compile flow
1. Flush open documents; copy changed files into `compile/` (aux files survive, so rebuilds are fast).
2. Choose main file and engine (request, then project setting, then detection).
3. Wait in the fair scheduler (bounded concurrency, one running compile per person).
4. Docker mode: `docker run --rm --network none --cap-drop ALL --read-only --user ... -v <project compile dir>:/work texforge-compiler latexmk -cd -<engine> -interaction=nonstopmode -file-line-error ...` with a timeout that removes the container. Local mode: the same latexmk command in-process with the restricted flags.
5. Parse the `.log` into diagnostics with hints; broadcast `compiled` to everyone in the project.

## Why zero dependencies?
Easy to audit, nothing to break, trivial to deploy. WebSocket framing, the OT engine, password hashing (`crypto.scrypt`) and the HTTP router are small and covered by tests.
