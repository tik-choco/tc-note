import { expect, it, vi } from "vitest";
import { createVault, type VaultAdapter } from "@tik-choco/mistvault";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { combineVaults } from "./combined";

const adapter = (app: string) => ({ app, schema: "1", snapshot: () => app, parse: () => app, merge: (local: string) => local,
  apply: vi.fn(), subscribe: () => () => {} }) satisfies VaultAdapter<string>;

it("runs both vaults from one set of controls", async () => {
  const provider = new MemoryProvider();
  const storage = memoryStorage();
  const [notes, data] = ["notes", "data"].map(app => createVault({ adapter: adapter(app), transport: provider, storage }));
  const vault = combineVaults(notes, data);
  const views = vi.fn();
  vault.subscribe(views);
  vault.enable();
  expect(data.getView().mode).toBe("auto");
  provider.advertise();
  await vi.waitFor(async () => {
    await vault.saveNow();
    expect(notes.getView().savedAt).toBeGreaterThan(0);
    expect(data.getView().savedAt).toBeGreaterThan(0);
  });
  expect(provider.heads.size).toBe(2);
  expect(vault.getView().savedAt).toBe(Math.min(notes.getView().savedAt, data.getView().savedAt));
  expect(views).toHaveBeenCalled();

  vault.setAppEnabled(false);
  expect([notes.getView().appEnabled, data.getView().appEnabled]).toEqual([false, false]);
  notes.setAppEnabled(true);
  expect(data.getView().appEnabled).toBe(true);
  vault.dispose();
});
