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
node --test tests/team.test.js # hosted workspace and access tests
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
