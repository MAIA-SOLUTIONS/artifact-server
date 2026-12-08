import {expect, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";

test.describe("Browser tab title", () => {
  test("the tab names the open page, the focus view and the settings section, and the page keeps its own title", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: "<!doctype html><html lang=\"en\"><head><title>Own page title</title></head><body><main><h1>Own page</h1></main></body></html>",
        idempotencyKey: "document-title-fixture",
        name: "Title fixture",
      });
      await localLogin(fixture);
      const reviewUrl = `${fixture.server.baseUrl}/review?project=prj_default&artifact=${published.body.artifact.id}&version=${published.body.version.id}`;

      await fixture.page.goto(reviewUrl);
      await expect(fixture.page).toHaveTitle("Title fixture · Artifacts");
      const preview = fixture.page.frameLocator(".as-artifact-frame").frameLocator("iframe");
      await expect(preview.locator("h1")).toHaveText("Own page");
      expect(await preview.locator("body").evaluate((body) => body.ownerDocument.title)).toBe("Own page title");

      await fixture.page.goto(`${reviewUrl}&view=focus`);
      await expect(fixture.page).toHaveTitle("Title fixture · Artifacts");

      await fixture.page.goto(`${fixture.server.baseUrl}/review/settings/members`);
      await expect(fixture.page).toHaveTitle("People · Artifacts");
      await fixture.page.goto(`${fixture.server.baseUrl}/review/settings/api-keys`);
      await expect(fixture.page).toHaveTitle("API keys · Artifacts");
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
