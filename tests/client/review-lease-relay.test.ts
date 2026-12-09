/**
 * A page open in Review asks for a new access to its saved data through the
 * review frame, which only relays; the host that holds the session answers.
 */

import {describe, expect, test} from "vitest";

import {
  pageLeaseReplyFor,
  pageLeaseRequestSchema,
} from "../../apps/web/src/review-frame/lease-relay.js";

describe("relaying a page's request for a new access", () => {
  test("only the page's exact request is recognised", () => {
    expect.hasAssertions();
    expect(pageLeaseRequestSchema.safeParse({type: "artifact-data/lease-request"}).success)
      .toBe(true);
    expect(pageLeaseRequestSchema.safeParse({type: "as-review-submit"}).success).toBe(false);
    expect(pageLeaseRequestSchema.safeParse("artifact-data/lease-request").success).toBe(false);
    expect(pageLeaseRequestSchema.safeParse(null).success).toBe(false);
  });

  test("the page receives only the new base URL, or a refusal", () => {
    expect.hasAssertions();
    expect(pageLeaseReplyFor({
      baseUrl: "https://review-abc.pages.example.test/",
      type: "as-review-lease",
    })).toEqual({
      baseUrl: "https://review-abc.pages.example.test/",
      type: "artifact-data/lease",
    });
    expect(pageLeaseReplyFor({type: "as-review-lease-failed"}))
      .toEqual({type: "artifact-data/lease-failed"});
  });
});
