/**
 * Developer ID signing and notarization for the macOS app.
 *
 * electron-builder signs the app and its disk image, and notarizes and
 * staples the app before it packs either download. This does the rest:
 * chooses the identity, notarizes and staples the disk image, and checks the
 * finished downloads. README.md, "Developer ID and notarization", says how to
 * set it up.
 */

import { $ } from "bun";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The Apple Developer team whose Developer ID a signed build must carry. */
export const TEAM = "43JD98Y785";

const FINGERPRINT = /^[0-9a-f]{40}$/i;

/**
 * The fingerprint of the Developer ID Application identity to sign with, from
 * the output of `security find-identity -v -p codesigning`. A name alone could
 * match an expired certificate or another team's.
 */
export function chooseIdentity(listing: string, wanted?: string): string {
  if (wanted !== undefined && !FINGERPRINT.test(wanted)) {
    throw new Error("--identity takes the 40 hexadecimal digits of a Developer ID Application fingerprint.");
  }
  const found = new Set<string>();
  for (const line of listing.split("\n")) {
    const match = /^\s*\d+\) ([0-9a-f]{40}) "Developer ID Application: .* \((\w+)\)"\s*$/i.exec(line);
    if (match?.[1] && match[2] === TEAM) found.add(match[1].toUpperCase());
  }
  const matches = [...found].filter((id) => !wanted || id === wanted.toUpperCase());
  if (matches.length === 0) {
    throw new Error(
      `No matching valid Developer ID Application identity for team ${TEAM}. Check security find-identity -v -p codesigning.`,
    );
  }
  if (matches.length > 1) {
    throw new Error(`Several Developer ID Application identities for team ${TEAM}. Choose one with --identity FINGERPRINT.`);
  }
  return matches[0] as string;
}

export async function developerIdentity(wanted?: string): Promise<string> {
  return chooseIdentity(await $`security find-identity -v -p codesigning`.text(), wanted);
}

/** How to sign in to Apple's notary service. */
export type Notary = { profile: string } | { key: string; keyId: string; issuer: string };

/**
 * A profile saved with `notarytool store-credentials`, or else the App Store
 * Connect API key in the variables electron-builder also reads. APPLE_API_KEY
 * is the path of the .p8 file.
 */
export function chooseNotary(profile: string | undefined, env: Record<string, string | undefined>): Notary | undefined {
  if (profile) return { profile };
  const { APPLE_API_KEY: key, APPLE_API_KEY_ID: keyId, APPLE_API_ISSUER: issuer } = env;
  if (!key && !keyId && !issuer) return undefined;
  if (!key || !keyId || !issuer) {
    throw new Error("Set all of APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER, or none of them.");
  }
  return { key, keyId, issuer };
}

/** The environment that has electron-builder notarize with `notary`, and nothing else it may find. */
export function notaryEnv(notary: Notary | undefined, env: Record<string, string | undefined>) {
  const {
    APPLE_ID: _id,
    APPLE_APP_SPECIFIC_PASSWORD: _password,
    APPLE_API_KEY: _key,
    APPLE_API_KEY_ID: _keyId,
    APPLE_API_ISSUER: _issuer,
    APPLE_KEYCHAIN: _keychain,
    APPLE_KEYCHAIN_PROFILE: _profile,
    ...rest
  } = env;
  if (!notary) return rest;
  if ("profile" in notary) return { ...rest, APPLE_KEYCHAIN_PROFILE: notary.profile };
  return { ...rest, APPLE_API_KEY: notary.key, APPLE_API_KEY_ID: notary.keyId, APPLE_API_ISSUER: notary.issuer };
}

/** Submit a signed disk image to Apple, wait for the answer, and staple the ticket to it. */
export async function notarizeDmg(dmg: string, notary: Notary): Promise<void> {
  const auth =
    "profile" in notary
      ? ["--keychain-profile", notary.profile]
      : ["--key", notary.key, "--key-id", notary.keyId, "--issuer", notary.issuer];
  const answer = await $`xcrun notarytool submit ${dmg} --wait --output-format json ${auth}`.quiet().nothrow();
  let result: { status?: string; id?: string } = {};
  try {
    result = JSON.parse(answer.stdout.toString());
  } catch {
    // Not an answer from Apple; what notarytool said is in stderr.
  }
  if (result.status !== "Accepted") {
    throw new Error(
      result.id
        ? `Apple did not accept ${dmg} (${result.status}). See xcrun notarytool log ${result.id}.`
        : `Couldn't submit ${dmg} to Apple.\n${answer.stderr.toString().trim()}`,
    );
  }
  await $`xcrun stapler staple ${dmg}`.quiet();
}

/**
 * What is wrong with a signature, from the output of `codesign --display
 * --verbose=4`. codesign itself only says whether a signature is intact, and
 * an ad hoc one is.
 */
export function signatureProblem(details: string, { runtime }: { runtime: boolean }): string | undefined {
  if (!/^Authority=Developer ID Application: /m.test(details)) return "has no Developer ID signature";
  if (!details.split("\n").includes(`TeamIdentifier=${TEAM}`)) return `isn't signed by team ${TEAM}`;
  if (!/^Timestamp=./m.test(details)) return "has no secure timestamp";
  // Apple notarizes only apps with the hardened runtime. A disk image runs nothing.
  if (runtime && !/^CodeDirectory .*flags=\S*runtime/m.test(details)) return "doesn't have the hardened runtime";
  return undefined;
}

async function checkSignature(path: string, options: { runtime: boolean }) {
  // codesign writes this to stderr.
  const details = (await $`codesign --display --verbose=4 ${path}`.quiet()).stderr.toString();
  const problem = signatureProblem(details, options);
  if (problem) throw new Error(`${path} ${problem}.`);
}

async function verifyApp(app: string, version: string, notarized: boolean) {
  await $`codesign --verify --deep --strict ${app}`.quiet();
  await checkSignature(app, { runtime: true });
  // To codesign, the server is one of the app's resources, not nested code, so
  // verifying the app says nothing about the server's own signature.
  await checkSignature(join(app, "Contents/Resources/server/easy-review"), { runtime: true });
  const frameworks = join(app, "Contents/Frameworks");
  for (const name of await readdir(frameworks)) await checkSignature(join(frameworks, name), { runtime: true });

  const found = (await $`plutil -extract CFBundleShortVersionString raw ${join(app, "Contents/Info.plist")}`.text()).trim();
  if (found !== version) throw new Error(`Expected easy-review ${version} in ${app}, not ${found}.`);
  if (notarized) {
    await $`xcrun stapler validate ${app}`.quiet();
    await $`spctl --assess --type execute --verbose=2 ${app}`.quiet();
  }
}

/**
 * Check a disk image and an update zip as people get them: their signatures,
 * and those of the copy of the app in each. With `notarized`, also their
 * tickets and that Gatekeeper lets them open.
 */
export async function verifyDownloads(
  { dmg, zip }: { dmg: string; zip: string },
  version: string,
  notarized: boolean,
): Promise<void> {
  await $`codesign --verify --strict ${dmg}`.quiet();
  await checkSignature(dmg, { runtime: false });
  if (notarized) {
    await $`xcrun stapler validate ${dmg}`.quiet();
    await $`spctl --assess --type open --context context:primary-signature --verbose=2 ${dmg}`.quiet();
  }

  const temp = await mkdtemp(join(tmpdir(), "easy-review-verify-"));
  const update = join(temp, "update");
  const volume = join(temp, "volume");
  try {
    await $`ditto -x -k ${zip} ${update}`.quiet();
    await verifyApp(join(update, "easy-review.app"), version, notarized);
    await $`mkdir ${volume}`;
    await $`hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint ${volume} ${dmg}`.quiet();
    try {
      await verifyApp(join(volume, "easy-review.app"), version, notarized);
    } finally {
      // If this fails it throws, and the folder with the volume in it stays.
      await $`hdiutil detach -quiet ${volume}`.quiet();
    }
  } finally {
    if (!(await $`mount`.text()).includes(volume)) await rm(temp, { recursive: true, force: true });
  }
}
