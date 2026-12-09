import {createHash} from "node:crypto";

import {z} from "zod";

import {
  ArtifactDataLimitExceeded,
  AuthorizationDenied,
  errorCodes,
  InvalidArtifactData,
  isArtifactServerFailure,
} from "../core/errors.js";
import type {ArtifactDataRecord, JsonValue} from "../core/model.js";
import {maximumArtifactDataValueBytes} from "../core/publishing-limits.js";
import {artifactServerFailureResponse} from "./artifact-http-failure.js";
import {pageDataScript} from "./page-data-script.js";

/** The reserved path prefix every content host answers for page data. */
export const pageDataPath = "/__artifact-data";
const scriptPath = `${pageDataPath}.js`;
/** WHY: the JSON envelope adds a few bytes around a value that may fill its whole limit. */
const envelopeAllowanceBytes = 1_024;

/** The page-data route a content-host request names. */
export type PageDataRoute =
  | {readonly kind: "entry"; readonly key: string}
  | {readonly kind: "list"}
  | {readonly kind: "script"};

/** Recognize a page-data path; null leaves the request to normal file serving. */
export function parsePageDataRoute(pathname: string): PageDataRoute | null {
  if (pathname === scriptPath) return {kind: "script"};
  if (pathname === pageDataPath || pathname === `${pageDataPath}/`) {
    return {kind: "list"};
  }
  if (!pathname.startsWith(`${pageDataPath}/`)) return null;
  const encoded = pathname.slice(pageDataPath.length + 1);
  if (encoded.includes("/")) return null;
  try {
    return {key: decodeURIComponent(encoded), kind: "entry"};
  } catch {
    return null;
  }
}

/** One entry as every protocol shows it. */
export function artifactDataEntryResponse(record: ArtifactDataRecord) {
  return {
    key: record.key,
    revision: record.revision,
    updatedAt: record.updatedAt,
    updatedBy: {name: record.updatedByName, principalId: record.updatedByPrincipalId},
    value: record.value,
  };
}

const scriptEtag = `"${createHash("sha256").update(pageDataScript).digest("hex")}"`;

/** Serve the browser script; it carries nothing private. */
export function pageDataScriptResponse(
  method: string,
  ifNoneMatch: string | undefined,
  crossOrigin: boolean,
): Response {
  const headers = new Headers({
    "Cache-Control": "public, no-cache, must-revalidate",
    "Content-Type": "text/javascript; charset=utf-8",
    ETag: scriptEtag,
    "X-Content-Type-Options": "nosniff",
  });
  if (crossOrigin) headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  if (ifNoneMatch === scriptEtag) return new Response(null, {headers, status: 304});
  return new Response(method === "HEAD" ? null : pageDataScript, {headers, status: 200});
}

/**
 * Headers every page-data answer carries. A Review lease host is reached from
 * the opaque origin of the sandboxed page, so it alone opens cross-origin
 * access, and only without credentials: the secret lease in the host name is
 * the credential there.
 */
export function pageDataHeaders(crossOrigin: boolean): Headers {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
  if (crossOrigin) {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  } else {
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
  }
  return headers;
}

/** The answer to a cross-origin preflight on a Review lease host. */
export function pageDataPreflightResponse(): Response {
  const headers = pageDataHeaders(true);
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  headers.set("Access-Control-Allow-Methods", "GET, PUT, DELETE");
  headers.set("Access-Control-Max-Age", "600");
  return new Response(null, {headers, status: 204});
}

/**
 * Refuse a request that another site could have forged with the cookie.
 * WHY: SameSite=Strict still sends the cookie from any other page of the same
 * registrable domain, and every version has its own host under that domain, so
 * the browser's own fetch metadata and the Origin header decide.
 */
function refusePageOrigin(): AuthorizationDenied {
  return new AuthorizationDenied({
    message: "Page data is available only to the page itself, from its own origin.",
  });
}

export function requireSamePageOrigin(
  requestUrl: URL,
  headers: {
    readonly origin: string | undefined;
    readonly secFetchSite: string | undefined;
  },
  method: string,
): void {
  const safe = method === "GET" || method === "HEAD";
  if (
    headers.secFetchSite !== undefined &&
    headers.secFetchSite !== "same-origin" &&
    !(safe && headers.secFetchSite === "none")
  ) throw refusePageOrigin();
  if (headers.origin === undefined) {
    if (!safe) throw refusePageOrigin();
    return;
  }
  let origin: URL;
  try {
    origin = new URL(headers.origin);
  } catch {
    throw refusePageOrigin();
  }
  // WHY: the server sees the plain-HTTP side of its proxy, so only the host can be compared.
  if (origin.host !== requestUrl.host) throw refusePageOrigin();
}

/** Read a request body, stopping as soon as it passes the limit. */
export async function readBoundedPageDataBody(request: Request): Promise<string> {
  const limit = maximumArtifactDataValueBytes + envelopeAllowanceBytes;
  const tooLarge = () => new ArtifactDataLimitExceeded({
    message: `A page-data request body is at most ${limit} bytes.`,
  });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  if (request.body === null) return "";
  let total = 0;
  const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > limit) controller.error(tooLarge());
      else controller.enqueue(chunk);
    },
  }));
  return new Response(bounded).text();
}

const valueEnvelope = z.object({value: z.json()});

/** Parse the `{value}` body of a write; invalid JSON or a missing value is a 422. */
export function parseValueEnvelope(text: string): JsonValue {
  let parsed: JsonValue;
  try {
    parsed = z.json().parse(JSON.parse(text));
  } catch {
    throw new InvalidArtifactData({message: "The request body is not valid JSON."});
  }
  const envelope = valueEnvelope.safeParse(parsed);
  if (!envelope.success) {
    throw new InvalidArtifactData({message: "The request body is {\"value\": <any JSON>}."});
  }
  return envelope.data.value;
}

/** Turn a failure into the JSON error answer, with the same headers as a success. */
export function pageDataFailureResponse(
  error: Error,
  headers: Headers,
): Response | null {
  const answer = new Headers(headers);
  if (isArtifactServerFailure(error)) {
    const failure = artifactServerFailureResponse(error);
    if (failure.status === 401) answer.set("Cache-Control", "private, no-store");
    return Response.json(
      {error: {code: failure.code, message: failure.message}},
      {headers: answer, status: failure.status},
    );
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      {error: {code: errorCodes.invalidInput, message: "The request does not match the page-data contract."}},
      {headers: answer, status: 422},
    );
  }
  return null;
}
