import {z} from "zod";

/** The message a page's `/__artifact-data.js` sends to ask for a new access. */
export const pageLeaseRequestSchema = z.object({
  type: z.literal("artifact-data/lease-request"),
});

/** The answer sent back to that page: a new lease base URL, or a refusal. */
export type PageLeaseReply =
  | {readonly baseUrl: string; readonly type: "artifact-data/lease"}
  | {readonly type: "artifact-data/lease-failed"};

/** The host messages that answer a page's request for a new access. */
export type LeaseHostMessage =
  | {readonly baseUrl: string; readonly type: "as-review-lease"}
  | {readonly type: "as-review-lease-failed"};

/** Translate the host's answer into the page's own. */
export function pageLeaseReplyFor(message: LeaseHostMessage): PageLeaseReply {
  return message.type === "as-review-lease"
    ? {baseUrl: message.baseUrl, type: "artifact-data/lease"}
    : {type: "artifact-data/lease-failed"};
}
