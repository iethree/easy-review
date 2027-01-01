/**
 * easy-review as a desktop app, for macOS and Linux.
 *
 *   bun run desktop                          run it from source
 *   bun run desktop:build                    package it for this machine's system and processor
 *                                              macOS → dist/desktop/*.dmg, *.zip
 *                                              Linux → dist/desktop/*.AppImage, *.deb
 *   bun run desktop:build --arch x64         … for x64 (Intel) instead (arm64, x64 or all)
 *   bun run desktop:build --platform linux   … for Linux instead (mac, linux or all)
 *   bun run desktop:build --platform all --arch all   … everything, as CI does
 *   bun run desktop:build --version 1.2.3    … stamped with this version (default: package.json's)
 *   bun run desktop:build --sign             … with the macOS app signed with your Developer ID
 *   bun run desktop:build --identity <sha1>  … with this Developer ID, if you have several
 *   bun run desktop:build --notarize <profile>  … signed, and notarized with this notarytool profile
 *
 * A Mac can package for both systems: electron-builder downloads the tools it
 * needs to make an AppImage and a .deb. Linux can package only for Linux.
 *
 * The app is a thin Electron shell around the same server as everywhere else
 * (see desktop/main.ts). Packaging builds two things: the server, compiled to
 * a single binary as `bun run build` does, and the shell, bundled into
 * out/desktop/app — a directory of its own, so the app carries only the shell
 * and not this project's node_modules (the client is inside the server
 * binary already).
 */

import { $ } from "bun";
import { cp, mkdir, rm } from "node:fs/promises";

import { chooseNotary, developerIdentity, notarizeDmg, notaryEnv, verifyDownloads } from "./signing.ts";

process.chdir(new URL("..", import.meta.url).pathname);

const args = process.argv.slice(2);
const packaging = args.includes("--build");
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

type Arch = "arm64" | "x64";
const archOption = option("--arch") ?? process.arch;
const arches: Arch[] = archOption === "all" ? ["arm64", "x64"] : [archOption as Arch];
if (!arches.every((a) => a === "arm64" || a === "x64")) {
  console.error(`  ✗ --arch must be arm64, x64 or all, not ${archOption}`);
  process.exit(2);
}

/** electron-builder's names, which are also what ${os} stands for in its config. */
type Platform = "mac" | "linux";
/** Bun's name for each, for its --target. */
const BUN_OS: Record<Platform, string> = { mac: "darwin", linux: "linux" };
const here: Platform | undefined = process.platform === "darwin" ? "mac" : process.platform === "linux" ? "linux" : undefined;
const platformOption = option("--platform") ?? here;
const platforms: Platform[] = platformOption === "all" ? ["mac", "linux"] : [platformOption as Platform];
if (packaging && !platforms.every((p) => p === "mac" || p === "linux")) {
  console.error(`  ✗ --platform must be mac, linux or all, not ${platformOption ?? process.platform}`);
  process.exit(2);
}
if (packaging && platforms.includes("mac") && process.platform !== "darwin") {
  console.error("  ✗ Only a Mac can package the macOS app. Use --platform linux.");
  process.exit(2);
}

for (const name of ["--identity", "--notarize"]) {
  if (packaging && args.includes(name) && (option(name) ?? "--").startsWith("--")) {
    console.error(`  ✗ ${name} needs a value`);
    process.exit(2);
  }
}
/**
 * Whether to sign the macOS app with a Developer ID: one from your keychain,
 * by its fingerprint, or the one that CSC_LINK (a .p12, as CI has it) or
 * CSC_NAME (a keychain identity) points to. Otherwise it is signed ad hoc,
 * which is enough on the Mac that built it.
 */
const fromKeychain = ["--sign", "--identity", "--notarize"].some((name) => args.includes(name));
const signing = platforms.includes("mac") && (fromKeychain || !!process.env.CSC_LINK || !!process.env.CSC_NAME);

const pkg = (await Bun.file("package.json").json()) as { version: string; description: string };
const version = option("--version") ?? pkg.version;
const electronVersion = ((await Bun.file("node_modules/electron/package.json").json()) as { version: string }).version;

const OUT = "out/desktop";
const APP = `${OUT}/app`;

async function step(label: string, run: () => Promise<unknown>) {
  const started = performance.now();
  try {
    await run();
  } catch (err) {
    // electron-builder reports its errors on stdout.
    const { stdout, stderr } = err as { stdout?: Buffer; stderr?: Buffer };
    const output = [stdout, stderr].map((o) => o?.toString().trim()).filter(Boolean);
    console.error(`\n  ✗ ${label}\n${output.join("\n") || err}`);
    process.exit(1);
  }
  console.log(`  ✓ ${label}  ${Math.round(performance.now() - started)}ms`);
}

await rm(APP, { recursive: true, force: true });
await mkdir(APP, { recursive: true });

await step("shell", async () => {
  await $`bun build ./desktop/main.ts --target node --format cjs --external electron --outfile ${APP}/main.cjs`.quiet();
  await cp("desktop/preload.cjs", `${APP}/preload.cjs`);
  await Bun.write(
    `${APP}/package.json`,
    JSON.stringify(
      {
        name: "easy-review",
        productName: "easy-review",
        version,
        description: pkg.description,
        main: "main.cjs",
        // On Linux, how the desktop matches the running window to the
        // launcher's easy-review.desktop, for its icon and name.
        desktopName: "easy-review.desktop",
      },
      null,
      2,
    ),
  );
});

if (!packaging) {
  // Electron itself downloads on first use (node_modules/electron/index.js).
  const electron = (await import("electron")).default as unknown as string;
  // Anything else on the command line is for Electron (--inspect, …).
  const env: Record<string, string | undefined> = {
    ...process.env,
    EASY_REVIEW_DEV_ROOT: process.cwd(),
    EASY_REVIEW_BUN: process.execPath,
  };
  // Set by Electron-based terminals and editors for their own children; left
  // in, Electron would start as plain Node and never open a window.
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = Bun.spawn([electron, APP, ...args], { stdio: ["inherit", "inherit", "inherit"], env });
  process.exit(await proc.exited);
}

// Before the slow part, so a missing identity or credential fails at once.
let identity: string | undefined;
let notary: ReturnType<typeof chooseNotary>;
if (signing) {
  await step("signing identity", async () => {
    if (fromKeychain) identity = await developerIdentity(option("--identity"));
    notary = chooseNotary(option("--notarize"), process.env);
  });
}

for (const platform of platforms) {
  for (const arch of arches) {
    const os = BUN_OS[platform];
    await step(`server (${os}-${arch})`, async () => {
      const dir = `${OUT}/server-${platform}-${arch}`;
      await rm(dir, { recursive: true, force: true });
      await $`bun build --compile --minify --target bun-${os}-${arch} ./main.ts --outfile ${dir}/easy-review`.quiet();
    });
  }
}

const config = {
  appId: "app.easy-review",
  productName: "easy-review",
  electronVersion,
  directories: { app: APP, output: "dist/desktop" },
  // Just the shell. electron-builder would otherwise pack this project's
  // dependencies too, which the server binary already carries.
  files: ["main.cjs", "preload.cjs", "package.json", "!node_modules/**"],
  npmRebuild: false,
  // The app is not a Node runtime for anyone else to borrow. This also makes it
  // ignore ELECTRON_RUN_AS_NODE, which Electron-based terminals pass on to
  // whatever they `open`.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
  },
  // electron-builder fills in ${os} and ${arch} for each app it packages.
  extraResources: [{ from: `${OUT}/server-\${os}-\${arch}`, to: "server" }],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholders
  artifactName: "${productName}-${version}-${arch}.${ext}",
  mac: {
    category: "public.app-category.developer-tools",
    // electron-builder makes the .icns from it. Redraw with `bun scripts/icon.ts`.
    icon: "desktop/icon.png",
    target: ["dmg", "zip"],
    darkModeSupport: true,
    // Without an identity here, electron-builder uses CSC_LINK or CSC_NAME.
    ...(signing ? (identity ? { identity } : {}) : { identity: "-" }),
    // Stop, rather than package an unsigned app, if the identity isn't there.
    forceCodeSigning: signing,
    // This also staples Apple's ticket to the app, before the downloads are
    // made from it.
    notarize: !!notary,
  },
  dmg: {
    title: "easy-review",
    sign: signing,
    // Stapling changes the disk image after electron-builder has hashed it for
    // latest-mac.yml. Updates only use the zip, so leave the image out.
    writeUpdateInfo: false,
  },
  linux: {
    // An AppImage runs on any distribution, as it is; a .deb installs on
    // Debian and Ubuntu, with a launcher, and (on Ubuntu 24.04 and later) the
    // AppArmor profile that lets Electron's sandbox start.
    target: ["AppImage", "deb"],
    icon: "desktop/icon.png",
    category: "Development",
    executableName: "easy-review",
    maintainer: "easy-review",
    synopsis: pkg.description,
  },
  deb: {
    // electron-builder's own list, plus ALSA: Electron won't start without
    // libasound.so.2, which a minimal Debian or Ubuntu doesn't have. Ubuntu
    // 24.04 renamed its package libasound2t64.
    depends: [
      "libgtk-3-0",
      "libnotify4",
      "libnss3",
      "libxss1",
      "libxtst6",
      "xdg-utils",
      "libatspi2.0-0",
      "libuuid1",
      "libsecret-1-0",
      "libasound2t64 | libasound2",
    ],
  },
};
await Bun.write(`${OUT}/electron-builder.json`, JSON.stringify(config, null, 2));

await rm("dist/desktop", { recursive: true, force: true });
await step(`app ${version} (${platforms.join(", ")}; ${arches.join(", ")})`, async () => {
  // electron-builder is Node software; run it under Node. One run for every
  // architecture, so its latest-mac.yml lists them all. Publishing is CI's
  // job (.github/workflows/release.yml), never electron-builder's.
  const flags = [...platforms.map((p) => `--${p}`), ...arches.map((a) => `--${a}`)];
  await $`node node_modules/electron-builder/cli.js ${flags} --publish never --config ${OUT}/electron-builder.json`
    .env(notaryEnv(notary, process.env))
    .quiet();
});

if (signing) {
  const downloads = arches.map((a) => {
    const base = `dist/desktop/easy-review-${version}-${a}`;
    return { dmg: `${base}.dmg`, zip: `${base}.zip` };
  });
  const credentials = notary;
  if (credentials) {
    await step("notarized disk images", () => Promise.all(downloads.map(({ dmg }) => notarizeDmg(dmg, credentials))));
  }
  await step(`verified ${notary ? "signatures and notarization" : "signatures (not notarized)"}`, async () => {
    for (const download of downloads) await verifyDownloads(download, version, !!notary);
  });
}

const arch = arches.includes(process.arch as Arch) ? (process.arch as Arch) : arches[0];
if (here === "mac" && platforms.includes("mac")) {
  console.log(`\n  Open it:  open "dist/desktop/mac${arch === "arm64" ? "-arm64" : ""}/easy-review.app"\n`);
} else if (here === "linux" && platforms.includes("linux")) {
  console.log(`\n  Run it:  dist/desktop/linux${arch === "arm64" ? "-arm64" : ""}-unpacked/easy-review\n`);
}
