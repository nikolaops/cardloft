# Cardloft

A kanban board with an offline desktop app for macOS and Windows and an optional self-hosted team workspace.

**Website:** https://nikolaops.github.io/cardloft/

![Cardloft kanban board](docs/assets/screenshot-light.png)

## Features

- Kanban board with drag-and-drop cards
- Sprint board and a separate backlog
- Custom columns with their own order and colors
- Tickets with description, private notes, priority, labels and comments
- Multiple fully separated projects, managed from the sidebar, each with a name, color and optional emoji
- Per-project notebook with colored sticky notes
- Native confirmation dialogs before anything is deleted
- Everything stored locally

## Download

Get the latest version from the [Releases](https://github.com/nikolaops/cardloft/releases/latest) page.

### macOS 13 or newer

1. Open `Cardloft-<version>-macos.dmg` and drag **Cardloft** into **Applications**.
2. The app is not notarized by Apple, so the first launch is blocked. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to the Cardloft message.

Runs natively on Apple silicon and Intel Macs.

### Windows 10 or 11

1. Unzip `Cardloft-<version>-windows.zip` to a folder of your choice, for example `C:\Users\<you>\Apps\Cardloft`.
2. Run `Cardloft.exe`. The app is not code-signed yet, so SmartScreen may warn you; click **More info → Run anyway**.

Cardloft uses the Microsoft Edge WebView2 Runtime, which is already installed on Windows 11 and up-to-date Windows 10. If it is missing, the app offers to open the download page.

## Where your data lives

| Platform | Location |
| --- | --- |
| macOS | `~/Library/Application Support/Cardloft/workspace.json` |
| Windows | `%APPDATA%\Cardloft\workspace.json` |

Back up or move that file to keep your boards. Every change is written to the file and to the web view's local storage, so a reload never loses work.

## Run in Docker

From the repository root, run:

```bash
docker compose up -d --build
```

Open [http://localhost:3300](http://localhost:3300). Set `CARDLOFT_PORT` to change the host port. The container runs as a non-root user and serves the static app. For access from another computer, run a TLS reverse proxy or set `CARDLOFT_BIND` to the interface you want to publish. The standalone app has no built-in authentication.

Boards are stored in the browser's local storage for that URL and browser profile. A different URL or profile has its own workspace.

## Self-hosted team workspace

Build the `team` target with `docker build --target team -t cardloft-team .`. Run a single instance as UID 1000 with a writable volume at `/var/lib/cardloft`. The shared workspace, team directory and revision are stored together in `team.json`. Back up the volume.

Run Cardloft accounts with optional OIDC sign-in, or use a trusted identity proxy as the exclusive sign-in. Use a separate data volume when switching between Cardloft accounts and the exclusive proxy mode because account IDs come from different sources.

### Cardloft accounts

For local evaluation with Docker, create the bootstrap key and run the team overlay:

```bash
install -d -m 0700 .cardloft
(umask 077; set -C; openssl rand -hex 32 > .cardloft/setup.key)
chmod 0444 .cardloft/setup.key
docker compose -f compose.yaml -f compose.local.yaml up -d --build
```

The host directory protects the key and its file mode lets the non-root container read its private mount. Open `http://localhost:3300`, choose **Use a setup code**, and activate the `admin` account with the code in `.cardloft/setup.key`. The code expires after 24 hours and can be used once. Choose a password of at least 12 characters.

In **Team members**, create accounts and share each one-time setup code privately with its recipient. Members set and change their own passwords. The administrator can suspend or restore access and issue a new setup code to reset a member's password and sign out existing sessions. Public deployments require HTTPS at a reverse proxy. The app uses secure, HTTP-only session cookies.

Docker is optional. With Node.js 24 or newer, run `npm ci` and then `node server.js` with `CARDLOFT_AUTH_MODE=local`, `CARDLOFT_SETUP_KEY_FILE` pointing to a protected bootstrap key, and `CARDLOFT_DATA_DIR` set to a private, writable directory. Set `CARDLOFT_LOCAL_ADMIN` before first start to choose a different administrator username. After activation, custom deployments can remove the bootstrap key mount and setting. To recover the administrator, mount a fresh random key as `CARDLOFT_ADMIN_RESET_KEY_FILE` for one restart, activate that account with the new code, then remove the recovery mount and setting. Repeated restarts with the same recovery key do not reset the account again.

### SSO with OIDC

Add `compose.oidc.yaml` on top of `compose.local.yaml` to add **Sign in with SSO** alongside the password form. Configure a confidential OIDC client with a signing key and the exact redirect URI `https://your-cardloft-host/api/auth/sso/callback`. Cardloft uses the authorization-code flow with PKCE, state and nonce.

Set `CARDLOFT_OIDC_ISSUER`, `CARDLOFT_OIDC_CLIENT_ID` and `CARDLOFT_OIDC_REDIRECT_URI`. Save the client secret in `.cardloft/oidc-client-secret` with the same host directory protection and mount permissions as the setup key, or set `CARDLOFT_OIDC_CLIENT_SECRET_FILE` directly when running without Compose. Set `CARDLOFT_OIDC_REQUIRED_GROUP` to enforce a named group from the provider’s `groups` claim in addition to the provider’s own access policy.

```bash
docker compose -f compose.yaml -f compose.local.yaml -f compose.oidc.yaml up -d --build
```

Sign in with the designated local admin account. In **Team members**, create users or open **SSO mapping** on an existing user. Set the verified SSO email and optionally the expected SSO username. The first successful SSO sign-in links the account to its provider issuer and subject. Cardloft never receives the identity provider’s password. Removing a mapping ends the account’s SSO sessions. Suspending the account blocks both sign-in methods.

The reverse proxy must pass the sign-in page, OIDC callback and session API through to Cardloft. Use HTTPS on the public hostname. Cardloft signs out its own session. The identity provider can retain its session for other applications.

### External identity proxy

Keep the team container's port 8080 on a private network. A trusted reverse proxy must authenticate every request and set these headers using its own credentials and verified identity:

| Header | Proxy supplies |
| --- | --- |
| `X-Cardloft-Proxy-Key` | A private random key of at least 32 characters |
| `X-Cardloft-User-Id` | A stable identifier from the identity provider, using letters, digits, hyphens or underscores |
| `X-Cardloft-Username` | The verified account username |

Override any client-supplied values for those headers. Set the same key in the container using `CARDLOFT_PROXY_KEY_FILE` or `CARDLOFT_PROXY_KEY`. Configure `CARDLOFT_TEAM_ADMINS` with comma-separated verified usernames to grant suspension and restore controls. Admission and sign-in are managed by the identity provider.

All admitted team members can edit shared projects and assign tickets. Users appear in the directory after their first sign-in. Existing browser workspaces can be copied from **Team members → Import projects from this browser**. Tickets, notes and comments in imported projects become visible to the team. If another edit wins a save conflict, download your draft before loading the current workspace. You can import the draft as a separate project copy.

## Building from source

Both builds run on macOS with Command Line Tools installed. The Windows build also needs the [.NET SDK](https://dotnet.microsoft.com/download) (8 or newer).

```bash
node tests/state.test.js      # offline web UI state tests
node --test tests/team.test.js tests/local-auth.test.js tests/oidc.test.js # hosted workspace and access tests
./scripts/build-macos.sh      # build/dist/Cardloft-<version>-macos.dmg
./scripts/build-windows.sh    # build/dist/Cardloft-<version>-windows.zip
```

### Project layout

| Path | Contents |
| --- | --- |
| `web/` | The app itself: HTML, CSS and JavaScript shared by both platforms |
| `macos/` | Native AppKit + WebKit host, app icon renderer and `Info.plist` |
| `windows/` | Native WinForms + WebView2 host (.NET Framework 4.8, built into Windows) |
| `scripts/` | Build scripts |
| `tests/` | Node tests for state persistence and migration |
| `docs/` | Landing page, published with GitHub Pages |

## Releasing

1. Update `VERSION`.
2. Commit, then tag and push: `git tag v$(cat VERSION) && git push origin main --tags`.

GitHub Actions builds both apps, launches the Windows build on a Windows runner as a smoke test, and publishes a release with the DMG and the zip attached.

## License

[MIT](LICENSE)
