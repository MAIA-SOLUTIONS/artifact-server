import {describe, expect, test} from "vitest";

import {formatDocumentTitle} from "../../apps/web/src/lib/document-title.js";

describe("browser tab title", () => {
  test("names the open section before the application", () => {
    expect(formatDocumentTitle("Temps Interact")).toBe("Temps Interact · Artifacts");
    expect(formatDocumentTitle("People")).toBe("People · Artifacts");
    expect(formatDocumentTitle("Sign in")).toBe("Sign in · Artifacts");
  });

  test("shows the application alone when nothing is open", () => {
    expect(formatDocumentTitle(null)).toBe("Artifacts");
    expect(formatDocumentTitle("")).toBe("Artifacts");
    expect(formatDocumentTitle("   ")).toBe("Artifacts");
  });
});
