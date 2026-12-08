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
  const root = new URL("/__artifact-data", script.src);

  class ArtifactDataError extends Error {
    constructor(message, status, code, options) {
      super(message, options);
      this.name = "ArtifactDataError";
      this.status = status;
      this.code = code;
    }
  }

  async function call(method, key, body, signal) {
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
