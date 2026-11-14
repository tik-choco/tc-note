import { afterEach, describe, expect, it, vi } from "vitest";

const code = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";

function browser(url: string) {
  const location = { href: url };
  const history = {
    state: { noteId: "note-1" },
    replaceState: vi.fn((_state: unknown, _title: string, next: string) => { location.href = next; }),
  };
  vi.stubGlobal("window", { location, history });
  return { location, history };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("vault device links", () => {
  it("removes the secret on load, preserves routing, and waits for confirmation", async () => {
    const { location, history } = browser(`https://example.test/tc-note/?note=note-1#view=reader&tc-vault=${code}`);
    const link = await import("./link");
    expect(location.href).toBe("https://example.test/tc-note/?note=note-1#view=reader");
    expect(history.replaceState).toHaveBeenCalledWith(history.state, "", location.href);
    expect(link.hasPendingVaultLink()).toBe(true);

    const importer = vi.fn(() => true);
    const updated = vi.fn();
    const unsubscribe = link.subscribeVaultLink(updated);
    expect(importer).not.toHaveBeenCalled();
    expect(link.confirmVaultLink(importer)).toBe(true);
    expect(importer).toHaveBeenCalledWith(code);
    expect(link.hasPendingVaultLink()).toBe(false);
    expect(updated).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("retains a pending link after a failed import and clears it on cancellation", async () => {
    const { location } = browser("https://example.test/tc-note/?note=note-1#section");
    const link = await import("./link");
    expect(location.href).toBe("https://example.test/tc-note/?note=note-1#section");
    location.href = `https://example.test/tc-note/?note=note-1#tc-vault=${code}`;
    expect(link.captureVaultLink()).toBe(true);
    expect(link.confirmVaultLink(() => false)).toBe(false);
    expect(link.hasPendingVaultLink()).toBe(true);
    link.cancelVaultLink();
    expect(link.hasPendingVaultLink()).toBe(false);
    expect(link.confirmVaultLink(vi.fn())).toBe(false);
  });

  it("removes invalid codes without making an import available", async () => {
    const { location } = browser("https://example.test/tc-note/?room=abc#tc-vault=invalid");
    const link = await import("./link");
    expect(location.href).toBe("https://example.test/tc-note/?room=abc");
    expect(link.hasPendingVaultLink()).toBe(false);
  });
});
