/**
 * What selecting text in the page may do.
 *
 * The viewer's `comment` mode opens a comment composer the moment text is
 * selected and moves focus into it, which makes copying impossible. In
 * Interact mode (the default reading mode) a selection must only be a
 * selection: the viewer's own `selection` mode shows a small toolbar with
 * Copy and Comment next to it and leaves focus and the selection alone.
 */

import { z } from "zod";

/** The only field of a message from the page that this policy reads. */
export const bridgeMessageSchema = z.object({type: z.string()}).loose();

/** The viewer mode for the current Interact or Annotate choice. */
export function viewerModeFor(annotateModeActive: boolean): "comment" | "selection" {
  return annotateModeActive ? "comment" : "selection";
}

const typeToCommentMessage = "plannotator-bridge-keytype";

/**
 * Whether a message type from the page is the viewer's "a letter was typed while
 * text is selected" signal, which would open a comment pre-filled with that
 * letter. WHY: outside Annotate mode, typing after a selection must not start
 * a comment; Copy and Comment stay one click away in the toolbar.
 */
export function isTypeToCommentOutsideAnnotate(
  messageType: string,
  annotateModeActive: boolean,
): boolean {
  return !annotateModeActive && messageType === typeToCommentMessage;
}
