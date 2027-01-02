# easy-review

Review GitHub pull requests from the keyboard, with your queue, the diff, and your draft review side by side. Run Claude Code or Codex reviewers in parallel and see their findings directly in the diff.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./preview-light.png">
  <img src="./preview.png" alt="easy-review showing a PR queue, a webhook retry diff with inline findings from Reliability and Performance reviewers, and a draft GitHub review with three comments">
</picture>

## Get started

easy-review uses your local GitHub CLI sign-in. Install Git and [GitHub CLI](https://cli.github.com/), then run `gh auth login` if needed. AI reviewers are optional.

- **Desktop** — [Download the latest release](https://github.com/iethree/easy-review/releases/latest) for macOS or Linux. See the [installation notes](#desktop-installation) for your platform.
- **Browser** — Install [Bun](https://bun.sh/), run these commands from the repository root, and open [localhost:5175](http://localhost:5175).

```sh
bun install
bun run dev
```

## Review a pull request

**Review** lists requests for you and your teams. **Mine** shows open PRs you wrote or were assigned. Use **Reviewed** for past reviews and **Archive** for items you’ve set aside. If someone requests your review again, the PR returns to **Review**.

Press `/` to filter by title, author, repository, or PR number. Try `repo:relay is:failing` or `author:maya-chen is:ai-reviewed`. easy-review remembers your list, filter, sort order, and open tab across launches.

1. Open **Diff** to read the code alongside GitHub comments and AI findings. Expand unchanged lines for context.
2. Write a line comment or click **+** on a finding you agree with. If GitHub can’t anchor the finding to the diff, easy-review adds it to the summary.
3. Click the clipboard icon to open **Your review**. Edit the drafts, then choose **Comment**, **Request changes**, or **Approve**. Drafts stay local until you submit. On your own PRs, you can leave a comment. **Copy review** copies the draft as Markdown.
4. When a PR meets all of its merge requirements and you can push to the repository, **Merge** appears beside the review buttons. It squashes by default; the confirmation offers whichever other methods the repository allows. Branches with a merge queue are still merged on GitHub.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `j` / `k` or `s` / `w` | Next / previous PR |
| `←` / `→` | Switch tabs |
| `↑` / `↓` | Scroll the code |
| `c` | Choose a reviewer or switch between a review and the diff |
| `o` | Hide or show the list |
| `Shift+H` | Archive or restore the selected item |
| `Shift+R` | Refresh from GitHub |
| `?` | See all shortcuts |

## Review with Claude Code or Codex

Install and sign in to either CLI or both. **Settings → AI review** shows which CLIs easy-review found. Set a default model for each provider, a timeout, and a limit on simultaneous reviews. Reviews run in local Git worktrees so you can keep working in your checkout. Safe mode is on by default.

In **Settings → Reviewers**, give each reviewer its own instructions, provider, model, and concurrency limit. For example, ask one reviewer to check failure handling and another to look for slow queries. Reviewer definitions live in `~/.easy-review/reviewers` as Markdown files. Put shared rules in **Settings → Global instructions**.

- Use **+** beside the PR tabs to choose a reviewer. The **New review** button in the top bar also accepts a GitHub link to a PR, a comparison between commits, or a whole repository.
- Open **Reviews in progress** to check running jobs. Each finished review shows its verdict and findings, along with the model, duration, turns, and usage when available.
- Use **Ask** to follow up on a finding while the review session and checkout are available. Use **Re-run** to review a newer commit.

### Diffs and repositories

Reviews of a diff or a whole repository have **Your review** too. Add findings with **+**, and comment on lines of a diff. There’s no PR to post to, so instead of GitHub’s buttons you can use **Copy review**, **Send to T3 Code**, or **Send to kban**. Findings about lines outside the diff keep their own file and line, since GitHub doesn’t have to accept them.

## Send a draft review to T3 Code

This integration is **off by default**. Turn it on in **Settings → AI review → Enable T3 Code integration**. Enabling it sends nothing. Direct sending requires a running T3 Code instance and the `t3` CLI on the easy-review server’s `PATH`.

1. Open **Your review** with the clipboard icon. Write a summary, add line comments, or use **+** to bring in findings from any reviewer. Edit or remove anything you don’t want to send.
2. Click **Send to T3 Code** in the sidebar. Choose **Fix**, **Investigate**, or **Fix and push** and add optional instructions. **Copy prompt** works without the T3 CLI.
3. Check the destination. easy-review remembers your choice for the PR, diff, or repository, or preselects a unique matching thread. You can choose a different thread or checkout. **New thread** creates a worktree based on the reviewed commit, which must exist in that checkout.
4. Click **Send to T3 Code** in the dialog or press `⌘/Ctrl + Enter`. This sends the edited summary and line comments, keeps your draft, and leaves GitHub review submission up to you. If delivery is unconfirmed, check T3 before retrying.

**T3 history** records confirmed sends in this browser or desktop app. Click **Sent to T3** on a finding to copy the thread ID. When the PR head changes, **Re-review** can run the reviewers whose findings you included. Switching the integration off prevents further sends and leaves existing turns running.

## Send review findings to kban

Turn on **Settings → AI review → Enable kban integration** (off by default). Pick findings and add your own comments in the review pane, then click **Send to kban**, next to **Send to T3 Code** if you use both. Either integration works without the other.

One click creates one card in the board’s first column with your summary and line comments as you edited them, plus a GitHub link and the reviewed commit. Findings you haven’t added are left out. A comment added from a review names its reviewer. For a PR, easy-review checks that the PR head is still current. Remove comments on older commits before sending.

The button appears once easy-review has a completed review of the repository and its main checkout has a valid `.kban` file at its root. You can keep `.kban` gitignored. Linked worktrees don’t need a copy. easy-review uses the [kban.dev](https://kban.dev) project linked there and keeps the key on the local server.

Click **View kban card** to open the card. If you change your draft, **Send to kban** comes back and creates another card. Your draft stays intact and nothing is submitted to GitHub. If creation is unconfirmed, check the board before retrying.

## Desktop installation

The Electron app runs the same local server as the browser version. Links open in your browser.

### macOS

Choose the `.dmg` for Apple silicon or Intel and drag easy-review to Applications. If macOS blocks the first launch, the release was built before [signing](#developer-id-and-notarization) was set up. Use **System Settings → Privacy & Security → Open Anyway**.

When launched from Finder, easy-review reads your login shell’s `PATH` to find the CLIs. If a review finishes in the background, click its notification to open it.

The app checks for updates at startup and asks before installing them. You can also use **easy-review → Check for Updates…**. Updates need a writable installation, so launch the app from Applications instead of the disk image.

### Linux

Install the `.deb` on Debian or Ubuntu with `sudo apt install ./easy-review-<version>-amd64.deb`, or make the `.AppImage` executable and run it. Choose the build for your architecture.

Electron’s sandbox needs unprivileged user namespaces. On Ubuntu 24.04 and later, the `.deb` installs an AppArmor profile for this. If the AppImage reports a `chrome-sandbox` error, prefer the `.deb` where available. The `--no-sandbox` workaround disables Chromium’s sandbox.

Settings and Reviewers are in the **File** menu. When an update is available, the app offers to open its release page.

## Development

Run `bun run lint`, `bun run typecheck`, and `bun test` before pushing. [CI](.github/workflows/checks.yml) runs these on Linux and runs `bun test macos.test` separately on macOS for tests that use Apple’s signing and packaging tools.

```sh
bun run desktop                          # Run the desktop app from source
bun run desktop:build                    # Package for this machine in dist/desktop/
bun run desktop:build --platform linux   # mac, linux, or all
bun run desktop:build --arch x64         # arm64, x64, or all
```

If running from source on Linux fails with a `chrome-sandbox` error, check that root owns `node_modules/electron/dist/chrome-sandbox` and that its mode is `4755`.

Every push to `main` triggers the [release workflow](.github/workflows/release.yml). It builds macOS `.dmg` and `.zip` files and Linux `.AppImage` and `.deb` packages for arm64 and x64. Patch versions increment within the series in [package.json](package.json). Change the series to `0.2.0`, for example, to start a new minor version.

### Developer ID and notarization

Local macOS builds are signed ad hoc and need no Apple account. With a Developer ID Application certificate and its private key in your login keychain, sign one instead:

```sh
security find-identity -v -p codesigning
bun run desktop:build --sign                    # Signed, for testing; Apple gets only timestamp requests
xcrun notarytool store-credentials easy-review  # Once, to save your notary credentials
bun run desktop:build --notarize easy-review    # Signed and notarized; uploads the app to Apple
```

[The scripts](scripts/signing.ts) accept only a valid identity for team `43JD98Y785`. If there are several, add `--identity FINGERPRINT` with the 40 hexadecimal digits from the first command. A `.p12` certificate in `CSC_LINK` and `CSC_KEY_PASSWORD` also works. Signing asks Apple for a timestamp for every file, so it takes several minutes. The build then checks the disk image, the update zip, and the copy of the app in each: signature, team, timestamp, and hardened runtime, and for notarized builds the stapled ticket and Gatekeeper’s verdict.

To sign releases on GitHub:

1. In Keychain Access, export only the Developer ID Application identity, with its private key, as a password-protected `.p12`. In App Store Connect, create a team API key and save its `.p8`. Keep both outside the repository.
2. Run these from the repository and enter the values they ask for. Organization secrets with the same names also work, if this repository has access to them.

   ```sh
   base64 -i /path/to/easy-review.p12 | gh secret set DEVELOPER_ID_P12
   gh secret set P12_PASSWORD
   gh secret set NOTARY_PRIVATE_KEY < /path/to/AuthKey.p8
   gh secret set NOTARY_KEY_ID
   gh secret set NOTARY_ISSUER
   ```

With none of these secrets, releases are signed ad hoc and the workflow says so. With only some of them, or if a check fails, the release stops.
