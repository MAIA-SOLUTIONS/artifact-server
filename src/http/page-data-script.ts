/**
 * The optional browser script a page loads to keep its choices on the server.
 * It is served at `/__artifact-data.js` on every version and Review host, and
 * it talks to the origin it was loaded from.
 */
export const pageDataScript = `"use strict";
(() => {
  const script = document.currentScript;
  if (!(script instanceof HTMLScriptElement) || script.src === "") {
    throw new Error(
      "artifact-data.js must be loaded with a classic <script src=\\"/__artifact-data.js\\"> tag.",
    );
  }
  let root = new URL("/__artifact-data", script.src);
  // WHY: inside Review the access is a lease in the host name that expires and is never extended by the server; only the Review application, which holds the person's session, can issue a new one.
  const framed = window.parent !== window && root.hostname.startsWith("review-");
  const renewalAnswerMilliseconds = 10000;
  let renewal = null;

  class ArtifactDataError extends Error {
    constructor(message, status, code, options) {
      super(message, options);
      this.name = "ArtifactDataError";
      this.status = status;
      this.code = code;
    }
  }

  function siblingOrigin(candidate) {
    const next = new URL(candidate);
    const suffix = (url) => url.host.slice(url.host.indexOf("."));
    if (next.protocol !== root.protocol || suffix(next) !== suffix(root)) {
      throw new Error("The new access is not on the origin family of this page.");
    }
    return next;
  }

  function renewLease() {
    renewal ??= new Promise((resolve, reject) => {
      const finish = (action) => {
        window.removeEventListener("message", onMessage);
        clearTimeout(deadline);
        renewal = null;
        action();
      };
      const onMessage = (event) => {
        if (event.source !== window.parent || event.data === null || typeof event.data !== "object") return;
        if (event.data.type === "artifact-data/lease" && typeof event.data.baseUrl === "string") {
          finish(() => {
            try {
              root = new URL("/__artifact-data", siblingOrigin(event.data.baseUrl));
              resolve();
            } catch (cause) {
              reject(cause);
            }
          });
        } else if (event.data.type === "artifact-data/lease-failed") {
          finish(() => reject(new Error("Review could not renew the access of this page.")));
        }
      };
      // WHY: a host that does not know the protocol never answers, and no event tells the page so.
      const deadline = setTimeout(
        () => finish(() => reject(new Error("Review did not answer the renewal request."))),
        renewalAnswerMilliseconds,
      );
      window.addEventListener("message", onMessage);
      window.parent.postMessage({type: "artifact-data/lease-request"}, "*");
    });
    return renewal;
  }

  async function attempt(method, key, body, signal) {
    const url = key === undefined
      ? root
      : new URL(root.pathname + "/" + encodeURIComponent(key), root);
    const init = {
      cache: "no-store",
      credentials: "same-origin",
      method,
      ...(signal === undefined ? {} : {signal}),
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = {"Content-Type": "application/json"};
    }
    let response;
    try {
      response = await fetch(url, init);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
      throw new ArtifactDataError("The server could not be reached.", 0, "NETWORK_ERROR", {cause});
    }
    if (response.status === 204) return null;
    let payload = null;
    try {
      payload = await response.json();
    } catch (cause) {
      if (response.ok) {
        throw new ArtifactDataError("The server answered with something that is not JSON.", response.status, "BAD_RESPONSE", {cause});
      }
    }
    if (!response.ok) {
      const failure = payload?.error;
      throw new ArtifactDataError(
        failure?.message ?? "The request failed.",
        response.status,
        failure?.code ?? "REQUEST_FAILED",
      );
    }
    return payload;
  }

  async function call(method, key, body, signal) {
    try {
      return await attempt(method, key, body, signal);
    } catch (error) {
      if (!(error instanceof ArtifactDataError) || error.status !== 401 || !framed) throw error;
      try {
        await renewLease();
      } catch (cause) {
        throw new ArtifactDataError(
          "The access of this page expired and could not be renewed: " + cause.message,
          401,
          "SESSION_EXPIRED",
          {cause: error},
        );
      }
      return attempt(method, key, body, signal);
    }
  }

  window.artifactData = Object.freeze({
    ArtifactDataError,
    /** Every saved entry: {key, value, revision, updatedAt, updatedBy}. */
    async list(options = {}) {
      return (await call("GET", undefined, undefined, options.signal)).entries;
    },
    /** The value saved under the key, or undefined when nothing is saved. */
    async get(key, options = {}) {
      try {
        return (await call("GET", key, undefined, options.signal)).entry.value;
      } catch (error) {
        if (error instanceof ArtifactDataError && error.code === "ARTIFACT_DATA_NOT_FOUND") return undefined;
        throw error;
      }
    },
    /** Save any JSON value under the key and return the saved entry. */
    async set(key, value, options = {}) {
      return (await call("PUT", key, {value}, options.signal)).entry;
    },
    /** Remove the key; removing a key that is not there is not an error. */
    async remove(key, options = {}) {
      await call("DELETE", key, undefined, options.signal);
    },
  });
})();
`;
