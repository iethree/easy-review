import { describe, expect, test } from "bun:test";

import { chooseIdentity, chooseNotary, notaryEnv, signatureProblem, TEAM } from "./signing.ts";

const A = "A".repeat(40);
const B = "B".repeat(40);
const identity = (fingerprint: string, team = TEAM, kind = "Developer ID Application") =>
  `  1) ${fingerprint} "${kind}: Test Person (${team})"`;

describe("choosing the identity", () => {
  test("only a Developer ID Application identity of the team will do", () => {
    const others = [identity(A, "OTHERTEAM"), identity(A, TEAM, "Apple Development")].join("\n");
    expect(() => chooseIdentity(others)).toThrow(/No matching/);
    expect(chooseIdentity(`${others}\n${identity(B)}\n     3 valid identities found`)).toBe(B);
    expect(() => chooseIdentity(`${others}\n${identity(B)}`, A)).toThrow(/No matching/);
  });

  test("with several, one has to be named", () => {
    const both = `${identity(A)}\n${identity(B)}`;
    expect(() => chooseIdentity(both)).toThrow(/Several/);
    expect(chooseIdentity(both, B.toLowerCase())).toBe(B);
    expect(chooseIdentity(`${identity(A)}\n${identity(A)}`)).toBe(A);
  });

  test("an identity is named by its fingerprint", () => {
    expect(() => chooseIdentity(identity(A), "Test Person")).toThrow(/40 hexadecimal/);
  });
});

describe("notary credentials", () => {
  const key = { APPLE_API_KEY: "/key.p8", APPLE_API_KEY_ID: "id", APPLE_API_ISSUER: "issuer" };

  test("come from a profile, or else from a complete API key", () => {
    expect(chooseNotary("mine", key)).toEqual({ profile: "mine" });
    expect(chooseNotary(undefined, key)).toEqual({ key: "/key.p8", keyId: "id", issuer: "issuer" });
    expect(chooseNotary(undefined, {})).toBeUndefined();
    expect(() => chooseNotary(undefined, { ...key, APPLE_API_ISSUER: "" })).toThrow(/all of/);
  });

  test("electron-builder gets those and no others", () => {
    const env = { PATH: "/bin", APPLE_ID: "someone", ...key };
    expect(notaryEnv({ profile: "mine" }, env)).toEqual({ PATH: "/bin", APPLE_KEYCHAIN_PROFILE: "mine" });
    expect(notaryEnv(chooseNotary(undefined, env), env)).toEqual({ PATH: "/bin", ...key });
    expect(notaryEnv(undefined, env)).toEqual({ PATH: "/bin" });
  });
});

describe("checking a signature", () => {
  const signed = [
    "CodeDirectory v=20500 size=459 flags=0x10000(runtime) hashes=3+7 location=embedded",
    "Authority=Developer ID Application: Test Person (43JD98Y785)",
    "Authority=Developer ID Certification Authority",
    "Timestamp=31 Dec 2026 at 09:00:00",
    `TeamIdentifier=${TEAM}`,
  ].join("\n");

  test("a timestamped Developer ID signature with the hardened runtime passes", () => {
    expect(signatureProblem(signed, { runtime: true })).toBeUndefined();
  });

  test("anything less is named", () => {
    const adHoc = "CodeDirectory v=20500 flags=0x10002(adhoc,runtime)\nSignature=adhoc\nTeamIdentifier=not set";
    expect(signatureProblem(adHoc, { runtime: true })).toMatch(/no Developer ID/);
    expect(signatureProblem(signed.replace(`=${TEAM}`, "=OTHERTEAM"), { runtime: true })).toMatch(/team/);
    // What codesign says when it couldn't get a timestamp from Apple.
    expect(signatureProblem(signed.replace("Timestamp=", "Signed Time="), { runtime: true })).toMatch(/timestamp/);
  });

  test("only code needs the hardened runtime", () => {
    const image = signed.replace("0x10000(runtime)", "0x0(none)");
    expect(signatureProblem(image, { runtime: true })).toMatch(/hardened runtime/);
    expect(signatureProblem(image, { runtime: false })).toBeUndefined();
  });
});
