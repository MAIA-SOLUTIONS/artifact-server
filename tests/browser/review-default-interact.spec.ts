import {expect, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";

test.describe("Review HTML mode", () => {
  test("a page opens in Interact mode and the Annotate choice is remembered", async ({browser}) => {
    const fixture = await startBrowserFixture(browser, {annotateByDefault: false});
    try {
      await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: "<!doctype html><html lang=\"en\"><title>Mode fixture</title><main><h1>Mode fixture</h1><button id=\"mode-action\" onclick=\"this.dataset.clicked = 'true'\">Action</button></main></html>",
        idempotencyKey: "default-interact-fixture",
        name: "Mode fixture",
      });
      await localLogin(fixture);
      await fixture.page.goto(`${fixture.server.baseUrl}/review`);

      const interactMode = fixture.page.getByRole("button", {name: /^Interact mode:/u});
      await expect(interactMode).toHaveAttribute("aria-pressed", "false");
      const preview = fixture.page.frameLocator(".as-artifact-frame").frameLocator("iframe");
      await preview.locator("#mode-action").click();
      await expect(preview.locator("#mode-action")).toHaveAttribute("data-clicked", "true");

      await interactMode.click();
      const annotateMode = fixture.page.getByRole("button", {name: /^Annotate mode:/u});
      await expect(annotateMode).toHaveAttribute("aria-pressed", "true");
      await fixture.page.reload();
      await expect(annotateMode).toHaveAttribute("aria-pressed", "true");
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
