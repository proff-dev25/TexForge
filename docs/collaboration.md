# Real-time collaboration

## What you get
- Several people edit the same file at once. Nobody has to wait, lock or merge.
- Colored cursors with names show where collaborators are.
- Creating, renaming, deleting and uploading files shows up for everyone immediately.
- When anyone compiles, everyone is told and the PDF refreshes.
- Works the same in the browser and in VS Code, and a browser user can edit with a VS Code user in the same file.
- Edits are saved on the server continuously. There is no Save button.

## How it works
Text is edited with **operational transformation**. The server keeps the authoritative copy of each open file. Every client sends small insert/delete operations tagged with the version it was based on; the server transforms them against anything that happened in between, applies them, acknowledges the sender and tells everyone else. Each client does the same with incoming operations, so everyone ends up with the same text. The algorithm is tested with thousands of random concurrent edits, including four simultaneous users with random network delays and dropped connections (`test/ot.test.js`).

Text offsets are UTF-16 code units everywhere (browser, VS Code, server).

## If your connection drops
The editor keeps working. When the connection returns, your offline edits are merged with what others did meanwhile. A status message shows "Disconnected - reconnecting" in the web UI.

## Files that are not edited live
Images, PDFs and other binary files are uploaded and downloaded as whole files. Only UTF-8 text files (`.tex`, `.bib`, `.sty`, `.cls`, ...) are edited live.

## Line endings
Live files use `\n`. If you upload a file with Windows line endings (`\r\n`) it is converted to `\n` the first time it is opened for live editing. LaTeX does not care.

## Known limits
- **Undo:** in the browser editor, `Ctrl+Z` can also undo a collaborator's most recent edit because the editor's history records every change. Per-user undo is on the [roadmap](roadmap.md).
- **Cursor labels** can lag by a few characters while someone is typing very fast.
- **VS Code:** if the editor and the synchronised text ever disagree, the synchronised text wins after a moment. This only matters if you type extremely fast at the exact instant a remote edit lands.
- **View-only** users can type locally but nothing is sent; the editor snaps back to the shared text.
- Comments, suggestions and revision history are not implemented yet.

## Using Git or your own editor instead
Collaboration does not stop you from working offline: `texforge clone`, edit anywhere, `texforge push`. Pushed text for a file that others have open is merged through the same pipeline, so it does not overwrite their edits (it is applied as a replace of the changed region). Prefer to `texforge pull` first so you start from the latest version.
