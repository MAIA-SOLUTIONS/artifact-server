import { z } from "zod";

/** Message the artifact's srcdoc sandbox posts to ask the review frame to open a link. */
export const outboundLinkMessageSchema = z.object({
  type: z.literal("as-artifact-open-link"),
  url: z.string().url(),
});

/** Link schemes the review frame agrees to open in a new tab. */
export const outboundLinkProtocols: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "mailto:",
]);

/**
 * Run inside the artifact's srcdoc sandbox, after `installFragmentLinks`.
 *
 * WHY: a link to another document would navigate the sandboxed frame itself,
 * which the review frame's CSP (no `frame-src`) refuses, leaving Chrome's
 * "This content is blocked" page; the sandbox also lacks `allow-popups`, so
 * `target="_blank"` links do nothing. The click is handed up to Review, which
 * shows a file of the same artifact in place and opens any other address in a
 * new tab while the click's user activation still holds.
 *
 * This function is serialized into an inline script and must be self-contained.
 */
export function installOutboundLinks(): void {
  window.addEventListener("click", (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0) return;
    const element = event.target;
    if (!(element instanceof Element)) return;
    const link = element.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    const href = link.getAttribute("href")?.trim();
    if (href === undefined || href === "" || href.startsWith("#")) return;

    event.preventDefault();
    window.parent.postMessage(
      {type: "as-artifact-open-link", url: link.href},
      "*",
    );
  });
}
