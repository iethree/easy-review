import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTarget, isNewer, parseLatestYml, zipFor } from "./updates.ts";

// As electron-builder writes it (see dist/desktop/latest-mac.yml after a build).
const LATEST = `version: 0.1.7
files:
  - url: easy-review-0.1.7-x64.zip
    sha512: 11D7QO3FIHdLfgmhq06gWt62A6JWgu7/qsSWssevB99EvDfkTb2AdR6ehgRLs9nIryq3JAo2pFgURZdzTgP9xQ==
    size: 151229315
  - url: easy-review-0.1.7-arm64.zip
    sha512: 5cCx6DygHnnRPdxFZRdnL4wF65lC8mt3aT9kp2XWUW6xtuZEvKt+3gVLiRx65i2VbHZP0HWrnkywAoNXBz/+eQ==
    size: 140932953
  - url: easy-review-0.1.7-arm64.dmg
    sha512: QUNMAXT2P6JaAdyLVXpzfec+YDu0LM6eaa6zCdX5FjbDfn8tgDx2S3+1Yxgz4p+q85PyWfAMR6TmWyukOr35iw==
    size: 145144460
path: easy-review-0.1.7-x64.zip
sha512: 11D7QO3FIHdLfgmhq06gWt62A6JWgu7/qsSWssevB99EvDfkTb2AdR6ehgRLs9nIryq3JAo2pFgURZdzTgP9xQ==
releaseDate: '2026-10-26T22:49:33.467Z'
`;

test("latest-mac.yml gives the version and every file with its hash and size", () => {
  const release = parseLatestYml(LATEST);
  expect(release.version).toBe("0.1.7");
  expect(release.files.map((f) => f.url)).toEqual([
    "easy-review-0.1.7-x64.zip",
    "easy-review-0.1.7-arm64.zip",
    "easy-review-0.1.7-arm64.dmg",
  ]);
  expect(release.files[1]).toEqual({
    url: "easy-review-0.1.7-arm64.zip",
    sha512: "5cCx6DygHnnRPdxFZRdnL4wF65lC8mt3aT9kp2XWUW6xtuZEvKt+3gVLiRx65i2VbHZP0HWrnkywAoNXBz/+eQ==",
    size: 140932953,
  });
});

test("a latest-mac.yml without a version is refused", () => {
  expect(() => parseLatestYml("files: []\n")).toThrow(/no version/);
});

test("the zip is chosen by architecture, never the dmg", () => {
  const release = parseLatestYml(LATEST);
  expect(zipFor(release, "arm64")?.url).toBe("easy-review-0.1.7-arm64.zip");
  expect(zipFor(release, "x64")?.url).toBe("easy-review-0.1.7-x64.zip");
  expect(zipFor(release, "ia32")).toBeUndefined();
});

test("versions compare numerically, part by part", () => {
  expect(isNewer("0.1.10", "0.1.9")).toBe(true);
  expect(isNewer("0.2.0", "0.1.99")).toBe(true);
  expect(isNewer("1.0.0", "0.9.9")).toBe(true);
  expect(isNewer("0.1.7", "0.1.7")).toBe(false);
  expect(isNewer("0.1.6", "0.1.7")).toBe(false);
  expect(isNewer("v0.1.8", "0.1.7")).toBe(true);
});

test("an app on its disk image, or translocated, can't update itself", async () => {
  expect(await installTarget("/Volumes/easy-review/easy-review.app/Contents/MacOS/easy-review")).toEqual({
    problem: expect.stringMatching(/Applications/),
  });
  expect(
    await installTarget("/private/var/folders/x/AppTranslocation/ABC/d/easy-review.app/Contents/MacOS/easy-review"),
  ).toEqual({ problem: expect.stringMatching(/Applications/) });
  expect(await installTarget("/usr/local/bin/easy-review")).toEqual({ problem: expect.stringMatching(/bundle/) });
});

test("an app in a folder you can write to can update itself", async () => {
  const dir = await mkdtemp(join(tmpdir(), "er-target-"));
  const exec = join(dir, "easy-review.app/Contents/MacOS/easy-review");
  expect(await installTarget(exec)).toEqual({ bundle: join(dir, "easy-review.app") });
});

// Downloading and swapping a real signed bundle needs codesign and ditto, so
// those tests are in updates.macos.test.ts.
