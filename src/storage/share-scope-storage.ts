import type {ArtifactShareScope} from "../core/ports.js";

/**
 * Bind values for `(? = 1 OR EXISTS (… artifact_shares … email = ?))`:
 * the first selects every artifact, the second names the email a guest reads as.
 */
export function shareScopeParameters(
  scope: ArtifactShareScope,
): readonly [number, string | null] {
  return scope.kind === "all" ? [1, null] : [0, scope.email];
}
