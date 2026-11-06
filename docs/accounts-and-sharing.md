# Accounts and sharing

## Accounts
- Sign up with a username (3-32 characters: letters, digits, `.`, `-`, `_`) and a password (8+ characters).
- The **first account** on a server is the administrator.
- Passwords are stored as salted scrypt hashes. Sessions use an HTTP-only cookie (web) or a personal access token (CLI and VS Code).
- Login attempts are throttled per IP and username.
- `TEXFORGE_SIGNUP=closed` stops new sign-ups; the first account can still be created. To add people on a closed server, temporarily set it to `open`, or create accounts and share projects before closing it.
- `TEXFORGE_AUTH=off` turns accounts off entirely (single user, for your own machine).

## Roles
| Role | Can |
|------|-----|
| **Owner** | Everything: rename, delete, manage people and links |
| **Editor** | Edit files, upload, rename, delete files, change main file and engine, compile |
| **Viewer** | Read files, watch edits live, compile and view the PDF |

## Inviting people
- **By username:** *Share -> Add by username* (web), `texforge projects invite <id> <username>`, or *TexForge: Share Project* (VS Code).
- **By link:** create an edit link or a view link. Anyone who signs in and opens the link joins with that role. Revoke a link in the Share dialog to stop it working (people who already joined stay).

## Leaving and removing
Members can *Leave* a project from the project list. The owner can remove anyone in the Share dialog. Deleting a project removes it for everyone.

## Administration
There is no admin console yet. Accounts live in `data/users.json` and projects in `data/projects/<id>/`. To remove an account, stop the server and delete its entry from `users.json` (and its sessions from `sessions.json`). Back up `data/` regularly.
