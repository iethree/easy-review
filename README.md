# easy-review

Github's review UI is too slow for the volume of code review I'm doing every day.

This is a fast, multi-paned review UI that uses your local github CLI, and the Claude Code or Codex CLI, for agent review assistance.

![screenshot](./preview.png)

- Keyboard shortcuts for fast navigation.
- My PRs: your own open pull requests and the ones assigned to you, for self-review — Claude reviewers and comments (GitHub doesn't let you approve your own).
- Worktrees for multitasking.
- Claude's findings as cards: add the ones you agree with to your review — on their line in the diff where GitHub allows, in the summary otherwise — and submit it from the review pane on the right.
- Several Claude reviewers at once — "Security", "Performance", your own — each with its own instructions, kept as Markdown files in `~/.easy-review/reviewers`.
- Each reviewer runs in Claude Code or Codex, on a model of its own: pick it in Settings → Reviewers, from the models each CLI lists, grouped by CLI and cheapest first. A reviewer left on the default takes the model set for its CLI in Settings → AI review, which also shows which CLIs were found.

## How to use

```bash
bun install
gh auth login    # if you aren't already signed in
bun run dev      # http://localhost:5175
```

Before you push: `bun run lint`, `bun run typecheck` and `bun test`. CI runs all three on every push to `main` and every pull request (`.github/workflows/checks.yml`).

### T3 Code (optional)

Settings → AI review → **Enable T3 Code integration** is off by default. Direct sending requires the local `t3` CLI on the server's PATH and a running T3 Code instance. Sending findings can start an agent turn in your project. Enabling the switch alone sends nothing. Switching it off prevents further requests and leaves turns already sent to T3 running.

Select current findings in one or more reviewer tabs on a PR. Choose **Fix**, **Investigate** or **Fix and push**, then **Copy prompt** or **Choose destination**. A unique linked thread is preselected. You can choose another thread or enter another checkout of the same repository. **New thread** starts in a new worktree based on the reviewed commit, which must exist in that checkout.

Use **Send to T3 Code** or ⌘/Ctrl + Enter inside the handoff controls. Check T3 before retrying an unconfirmed send. Copying works without the CLI and leaves your GitHub review untouched.

Confirmed sends get a **Sent to T3** marker. Click it to copy the thread ID. **T3 history** keeps references to the original reviews in this browser or desktop app. After the PR head changes, **Re-review** runs the same reviewers on the new commit, skipping reviews in progress or already completed for it.

## The desktop app (macOS and Linux)

```bash
bun run desktop                          # run it from source
bun run desktop:build                    # package it for this machine → dist/desktop/
bun run desktop:build --platform linux   # … for Linux (mac, linux or all; a Mac can package both)
bun run desktop:build --arch x64         # … for x64 (arm64, x64 or all)
```

On macOS that makes a `.dmg` and a `.zip`; on Linux, an `.AppImage` and a `.deb`.

The app is an Electron window around the same server: it runs the compiled server binary and shows it in a native title bar, with menus, and with links that open in your browser. When a Claude review finishes while the app is in the background, macOS tells you; click the notification to open the review. Opened from Finder, it reads your login shell's PATH, so `gh` and `claude` are found where your terminal finds them.

A local build is signed ad hoc, which is enough on the Mac that built it. To sign with a Developer ID, set `CSC_NAME` to a keychain identity, or `CSC_LINK` and `CSC_KEY_PASSWORD` to a .p12 certificate.

### Linux

Install the `.deb` on Debian or Ubuntu (`sudo apt install ./easy-review-<version>-amd64.deb`), or make the `.AppImage` executable and run it on any distribution. Electron's sandbox needs unprivileged user namespaces. Ubuntu 24.04 and later allow them only for programs with an AppArmor profile, which the `.deb` installs. If an AppImage stops with an error about `chrome-sandbox`, run it with `--no-sandbox`.

Running from source on Linux, the same error can come from `node_modules/electron/dist/chrome-sandbox`. Fix it with `sudo chown root` and `sudo chmod 4755` on that file, or run `bun run desktop --no-sandbox`.

On Linux, Settings and Reviewers are in the **File** menu. The app doesn't install its own updates there: when a newer release is out, it offers to open its release page.

### Releases

Every push to `main` publishes a GitHub release (`.github/workflows/release.yml`) with the macOS app (a `.dmg` for Apple silicon and one for Intel) and the Linux app (an `.AppImage` and a `.deb` for each of x64 and arm64). Versions count up by patch within the series in `package.json`: `0.1.0`, `0.1.1`, … — change it to `0.2.0` to start the next series.

Release builds are signed ad hoc, not notarized, so macOS won't open a downloaded copy the first time. Open it from **System Settings → Privacy & Security → Open Anyway**.

### Updates

The macOS app looks for a newer release when it starts, and asks before installing it; **easy-review → Check for Updates…** looks on demand. An update replaces the app where it is, so it has to be somewhere you can write to — your Applications folder, not the disk image.
