/**
 * A simple text selection in the review page never opens a comment: Copy and
 * the context menu keep working, and commenting needs an explicit action.
 */

import {describe, expect, test} from "vitest";

import {
  bridgeMessageSchema,
  isTypeToCommentOutsideAnnotate,
  viewerModeFor,
} from "../../apps/web/src/review-frame/selection-policy.js";

describe("selecting text in the review page", () => {
  test("Interact mode only shows the Copy and Comment toolbar; Annotate mode comments at once", () => {
    expect.hasAssertions();
    expect(viewerModeFor(false)).toBe("selection");
    expect(viewerModeFor(true)).toBe("comment");
  });

  test("typing after a selection starts a comment only in Annotate mode", () => {
    expect.hasAssertions();
    expect(isTypeToCommentOutsideAnnotate("plannotator-bridge-keytype", false)).toBe(true);
    expect(isTypeToCommentOutsideAnnotate("plannotator-bridge-keytype", true)).toBe(false);
  });

  test("every other message from the page is left alone", () => {
    expect.hasAssertions();
    expect(isTypeToCommentOutsideAnnotate("plannotator-bridge-selection", false)).toBe(false);
    expect(bridgeMessageSchema.safeParse({key: "a", type: "plannotator-bridge-keytype"}).success)
      .toBe(true);
    expect(bridgeMessageSchema.safeParse("plannotator-bridge-keytype").success).toBe(false);
    expect(bridgeMessageSchema.safeParse(null).success).toBe(false);
    expect(bridgeMessageSchema.safeParse({}).success).toBe(false);
  });
});
