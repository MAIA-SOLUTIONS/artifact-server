import {expect, test, type Page} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";

const guestEmail = "greg@example.test";

test.describe("Sharing a page with a person", () => {
  test("the Share window adds a person, changes the permission in place, and removes them", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: "<!doctype html><html lang=\"en\"><title>People fixture</title><main><h1>People fixture</h1></main></html>",
        idempotencyKey: "sharing-people-browser-fixture",
        name: "People fixture",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(
        `${fixture.server.baseUrl}/review?project=${published.artifact.projectId}&artifact=${published.artifact.id}`,
      );

      await fixture.page.getByRole("button", {exact: true, name: "Share"}).first().click();
      const share = fixture.page.locator(".as-share-popover[data-open]");
      const people = share.getByRole("region", {name: "People with access"});
      await expect(people).toBeVisible();
      await expect(people.getByText("Full access")).toBeVisible();

      await people.getByLabel("Email").fill(guestEmail);
      await people.getByLabel("Permission", {exact: true}).selectOption("comment");
      await people.getByRole("button", {name: "Add"}).click();
      const permission = people.getByLabel(`Permission for ${guestEmail}`);
      await expect(permission).toHaveValue("comment");

      // Changing the permission applies at once, without removing and adding the person again.
      await permission.selectOption("edit");
      await expect(permission).toHaveValue("edit");
      const stored = await fixture.page.request.get(
        `${fixture.server.baseUrl}/api/v1/artifacts/${published.artifact.id}/shares`,
      );
      expect(await stored.json()).toMatchObject({
        shares: [{email: guestEmail, permission: "edit"}],
      });

      await people.getByRole("button", {name: "Remove"}).click();
      await expect(people.getByLabel(`Permission for ${guestEmail}`)).toHaveCount(0);
      await expect(people.getByText("No one else has access to this page yet.")).toBeVisible();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("Settings lists people with a role menu, a page count for guests, and Remove", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: "<!doctype html><title>Count fixture</title>",
        idempotencyKey: "sharing-people-count-fixture",
        name: "Count fixture",
      })).body;
      await localLogin(fixture);
      // WHY: une mutation doit porter Origin et Sec-Fetch-Site de l'application ; page.request n'envoie ni l'un ni l'autre (403).
      const sharedStatus = await fixture.page.evaluate(async (input) => {
        const response = await fetch(input.url, {
          body: JSON.stringify({email: input.email, permission: "read"}),
          headers: {"content-type": "application/json", "X-CSRF-Token": input.token},
          method: "PUT",
        });
        return response.status;
      }, {
        email: guestEmail,
        token: await csrfToken(fixture.page),
        url: `${fixture.server.baseUrl}/api/v1/artifacts/${published.artifact.id}/shares`,
      });
      expect(sharedStatus).toBe(200);

      await fixture.page.goto(`${fixture.server.baseUrl}/review/settings/members`);
      const row = fixture.page.getByRole("row").filter({hasText: guestEmail});
      await expect(row).toBeVisible();
      await expect(row.getByText("1 page shared")).toBeVisible();
      const role = row.getByLabel(/^Role of /u);
      await expect(role).toHaveValue("guest");

      await role.selectOption("administrator");
      await expect(role).toHaveValue("administrator");
      await expect(row.getByText("Every page")).toBeVisible();
      await role.selectOption("guest");
      await expect(role).toHaveValue("guest");

      await row.getByRole("button", {name: "Remove"}).click();
      await fixture.page.getByRole("button", {name: "Remove person"}).click();
      await expect(row.getByText("inactive", {exact: true})).toBeVisible();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});

async function csrfToken(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((cookie) => cookie.name === "artifact_csrf");
  if (csrf === undefined) throw new Error("The browser has no CSRF cookie.");
  return csrf.value;
}
