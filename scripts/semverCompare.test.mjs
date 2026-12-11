import { describe, expect, it } from "vitest";
import { compareVersions, isNewer } from "./semverCompare.mjs";

describe("semverCompare", () => {
  it("never treats an older npm latest as an upgrade over a newer pinned pre-release", () => {
    // The exact pair that broke the public build: latest 0.3.0/0.7.1 vs pins.
    expect(isNewer("0.3.0", "0.3.1-beta.5")).toBe(false);
    expect(isNewer("0.7.1", "0.7.3-beta.6")).toBe(false);
  });

  it("upgrades when latest really is newer", () => {
    expect(isNewer("0.3.1", "0.3.1-beta.5")).toBe(true);
    expect(isNewer("0.7.3", "0.7.3-beta.6")).toBe(true);
    expect(isNewer("0.4.0", "0.3.9")).toBe(true);
  });

  it("orders pre-release identifiers per SemVer", () => {
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha.beta", "1.0.0-beta")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });
});
