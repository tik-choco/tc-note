import { expect, it } from "vitest";
import { translate } from "../i18n";

it("uses Traditional Chinese in the folder stop-sharing confirmation", () => {
  expect(translate("zh-TW", "folderShare.disableConfirm")).not.toMatch(/[夹吗]/);
});
