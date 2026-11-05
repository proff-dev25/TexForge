# Roadmap

Ideas, roughly in priority order. Pull requests welcome.

1. **SyncTeX**: click a PDF position to jump to the source line, and back (the `.synctex.gz` is already produced).
2. **Bundled PDF.js viewer** with zoom, search and auto-refresh, instead of the browser's built-in viewer.
3. **Per-job sandboxing**: run each compile in its own container or gVisor sandbox, enabling safe public hosting.
4. **Real-time collaboration** (CRDT, for example Yjs) with shareable project links.
5. **Accounts and saved projects** (optional module; the default stays account-free).
6. **Git integration**: clone/push a repository from the web UI.
7. **Autocomplete** for commands, labels and citation keys.
8. **Vendored front-end assets** for fully offline use.
9. **`texforge watch`** and live-reload in the CLI.
10. **TypeScript migration** of core and server with the same zero-dependency goal.
