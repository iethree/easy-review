// Downloading and swapping, against a real zip of a signed bundle. These need
// macOS tools (codesign, ditto), so they skip elsewhere. CI runs every
// *.macos.test.ts file on a macOS runner and the rest of the tests on Linux
// (see .github/workflows/checks.yml).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { $ } from "bun";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, swapScript } from "./updates.ts";

async function fakeApp(dir: string, marker: string): Promise<string> {
  const app = join(dir, "easy-review.app");
  await mkdir(join(app, "Contents/MacOS"), { recursive: true });
  await mkdir(join(app, "Contents/Resources"), { recursive: true });
  await $`cp /usr/bin/true ${join(app, "Contents/MacOS/easy-review")}`;
  await writeFile(
    join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>easy-review</string>
<key>CFBundleIdentifier</key><string>app.easy-review.test</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`,
  );
  await writeFile(join(app, "Contents/Resources/marker"), marker);
  await $`codesign --force --sign - ${app}`.quiet();
  return app;
}

describe.skipIf(process.platform !== "darwin")("updates on macOS", () => {
  let work: string;
  let zipBytes: Buffer<ArrayBuffer>;
  let sha512: string;
  let zipUrl: string;
  let releases: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), "er-update-"));
    const built = await fakeApp(join(work, "build"), "new");
    const zip = join(work, "update.zip");
    await $`ditto -c -k --keepParent ${built} ${zip}`;
    zipBytes = await readFile(zip);
    sha512 = createHash("sha512").update(zipBytes).digest("base64");

    const bytes = zipBytes;
    releases = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(bytes),
    });
    zipUrl = `http://127.0.0.1:${releases.port}/update.zip`;
  });
  afterAll(() => releases?.stop(true));

  test("a download that matches its checksum and signature unpacks to the app", async () => {
    const progress: number[] = [];
    const app = await download(zipUrl, { url: "update.zip", sha512, size: zipBytes.length }, (f) => progress.push(f));
    expect(app.endsWith("easy-review.app")).toBe(true);
    expect(await readFile(join(app, "Contents/Resources/marker"), "utf8")).toBe("new");
    expect(progress.at(-1)).toBe(1);
  });

  test("a download that doesn't match its checksum is refused", async () => {
    await expect(
      download(zipUrl, { url: "update.zip", sha512: "AAAA", size: zipBytes.length }, () => {}),
    ).rejects.toThrow(/checksum/);
  });

  test("the swap replaces the bundle once the app has exited, and keeps nothing behind", async () => {
    const installed = await fakeApp(join(work, "Applications"), "old");
    const update = await download(zipUrl, { url: "update.zip", sha512, size: zipBytes.length }, () => {});
    // A process that is already gone stands in for the quitting app; `open`
    // is stubbed so the test doesn't launch anything.
    const script = swapScript().replaceAll('open "$bundle"', "true");
    await $`/bin/sh -c ${script} swap 999999 ${installed} ${update}`;
    expect(await readFile(join(installed, "Contents/Resources/marker"), "utf8")).toBe("new");
    expect(await Bun.file(`${installed}.previous/Contents/Resources/marker`).exists()).toBe(false);
  });
});
