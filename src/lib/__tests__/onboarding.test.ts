import { describe, it, expect, beforeEach, vi } from "vitest";
import type { VNode } from "preact";
import { OnboardingOverlay } from "../../components/OnboardingOverlay";
import {
  completeOnboarding,
  isOnboardingDone,
  markOnboardingDone,
  shouldShowOnboarding,
  subscribeOnboardingRequests,
  requestOnboarding,
} from "../onboarding";

vi.mock("preact/hooks", () => ({
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: vi.fn(),
}));
vi.mock("../../hooks/useAppSettings", () => ({
  useAppSettings: () => ({ language: "en" }),
  useT: () => (key: string) => key,
}));
vi.mock("../llm", () => ({ requestTaskChat: vi.fn() }));

function nodes(value: unknown): VNode<any>[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (value === null || typeof value !== "object" || !("props" in value)) return [];
  const node = value as VNode<any>;
  return [node, ...nodes(node.props.children)];
}

const DONE_KEY = "tc-note:onboarding-done";
const NOTE_INDEX_KEY = "tc-note:index";

// This project's vitest setup runs in plain Node without jsdom, and Node's
// experimental global `localStorage` isn't a full Storage implementation
// (no clear()/removeItem()) — so stand in a minimal in-memory version for
// onboarding.ts's raw localStorage.getItem/setItem calls to hit. Mirrors the
// stub used in llmSettings.test.ts.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
});

// Minimal realistic slice of mistlib.ts's NoteMeta shape — only the fields
// that matter for this test are filled in with plausible values.
function makeStoredNote() {
  return {
    id: "n1",
    title: "My note",
    cid: "bafy-test",
    updatedAt: Date.now(),
    favorite: false,
    preview: "hello world",
    folderId: null,
  };
}

describe("shouldShowOnboarding", () => {
  it("is true on a fresh install (no keys at all)", () => {
    expect(shouldShowOnboarding()).toBe(true);
  });

  it("is false once the done flag is set", () => {
    markOnboardingDone();
    expect(shouldShowOnboarding()).toBe(false);
  });

  it("is false when tc-note:index already has notes, and persists the migration guard", () => {
    localStorage.setItem(NOTE_INDEX_KEY, JSON.stringify([makeStoredNote()]));
    expect(shouldShowOnboarding()).toBe(false);
    // Migration guard should have silently written the done flag so we don't
    // re-check on every subsequent launch.
    expect(isOnboardingDone()).toBe(true);
    expect(localStorage.getItem(DONE_KEY)).toBe("1");
  });

  it("treats corrupted tc-note:index JSON as no notes, without throwing", () => {
    localStorage.setItem(NOTE_INDEX_KEY, "{not valid json");
    expect(() => shouldShowOnboarding()).not.toThrow();
    expect(shouldShowOnboarding()).toBe(true);
  });

  it("treats an empty tc-note:index array as no notes", () => {
    localStorage.setItem(NOTE_INDEX_KEY, JSON.stringify([]));
    expect(shouldShowOnboarding()).toBe(true);
  });
});

describe("isOnboardingDone / markOnboardingDone", () => {
  it("is false before markOnboardingDone is called", () => {
    expect(isOnboardingDone()).toBe(false);
  });

  it("becomes true after markOnboardingDone", () => {
    markOnboardingDone();
    expect(isOnboardingDone()).toBe(true);
  });
});

describe("completeOnboarding", () => {
  it("marks onboarding done before the first-note button creates the first note, exactly once", () => {
    const createNote = vi.fn(() => {
      // The done flag must already be persisted when the note is created.
      expect(isOnboardingDone()).toBe(true);
    });
    const onClose = vi.fn();
    const overlay = OnboardingOverlay({
      onClose,
      onCreateFirstNote: () => completeOnboarding(createNote),
    });
    const start = nodes(overlay).find((node) =>
      node.type === "button" && node.props.children[0] === "sidebar.emptyState.create",
    );
    expect(start).toBeDefined();
    start!.props.onClick();
    expect(onClose).not.toHaveBeenCalled();
    expect(createNote).toHaveBeenCalledTimes(1);
    expect(shouldShowOnboarding()).toBe(false);
  });

  it("just marks onboarding done when no create callback is given", () => {
    completeOnboarding();
    expect(isOnboardingDone()).toBe(true);
  });
});

describe("onboarding re-open pub/sub", () => {
  it("invokes a subscribed listener on requestOnboarding", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOnboardingRequests(listener);
    requestOnboarding();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("stops invoking the listener after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOnboardingRequests(listener);
    unsubscribe();
    requestOnboarding();
    expect(listener).not.toHaveBeenCalled();
  });

  it("a throwing listener does not prevent other listeners from running", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const throwing = vi.fn(() => {
      throw new Error("boom");
    });
    const ok = vi.fn();
    const unsubscribeThrowing = subscribeOnboardingRequests(throwing);
    const unsubscribeOk = subscribeOnboardingRequests(ok);

    expect(() => requestOnboarding()).not.toThrow();
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();

    unsubscribeThrowing();
    unsubscribeOk();
    warnSpy.mockRestore();
  });
});
