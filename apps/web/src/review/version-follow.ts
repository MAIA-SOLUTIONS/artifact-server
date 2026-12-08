/**
 * Following the newest version of an artifact on the review page.
 *
 * A reader is "following" while the address carries no `version` parameter or
 * the version on screen is the artifact's current one. A reader who picked an
 * older version from the history is not: the page never moves them.
 */

/**
 * How often an open review page asks whether a newer version exists. A hidden
 * tab asks nothing and asks once on return, so this only paces a visible tab.
 */
export const versionFollowIntervalMilliseconds = 20_000;

/** Whether the page shows, or is waiting to show, the artifact's newest version. */
export function isFollowingLatest(
  selectedVersionId: string | null,
  currentVersionId: string | null,
): boolean {
  return selectedVersionId === null || selectedVersionId === currentVersionId;
}

export interface VersionFollowInput {
  /** True while a comment draft with text exists for this artifact. */
  readonly draftActive: boolean;
  /** The current version the page knew before this refresh. */
  readonly knownCurrentVersionId: string;
  /** The current version the server reports now. */
  readonly latestVersionId: string;
  /** True while the page already offers the new version instead of showing it. */
  readonly offerPending: boolean;
  readonly selectedVersionId: string | null;
}

export type VersionFollowDecision =
  /** Nothing to do: no new version, or the reader chose an older one. */
  | { readonly kind: "stay" }
  /** Show the new version now. */
  | { readonly kind: "switch" }
  /** Keep the page as it is and offer a button, so typed text is not lost. */
  | { readonly kind: "offer" };

/** What a refresh that read the artifact's current version should do to the page. */
export function decideVersionFollow(input: VersionFollowInput): VersionFollowDecision {
  if (input.latestVersionId === input.knownCurrentVersionId) {
    return { kind: "stay" };
  }
  if (input.offerPending) return { kind: "offer" };
  if (!isFollowingLatest(input.selectedVersionId, input.knownCurrentVersionId)) {
    return { kind: "stay" };
  }
  return input.draftActive ? { kind: "offer" } : { kind: "switch" };
}

export interface AddressVersionInput {
  readonly currentVersionId: string | null;
  readonly offerPending: boolean;
  readonly selectedVersionId: string | null;
}

/**
 * The `version` parameter to write into the address bar, or null for none.
 *
 * WHY: a reader who follows the newest version must not have an exact version
 * frozen into the address, or a reload or a bookmark would reopen the old one.
 * While the artifact is still loading its current version is unknown, so an
 * explicit version from the opened link is kept as given.
 */
export function addressVersionId(input: AddressVersionInput): string | null {
  if (input.offerPending) return null;
  if (input.currentVersionId === null) return input.selectedVersionId;
  return isFollowingLatest(input.selectedVersionId, input.currentVersionId)
    ? null
    : input.selectedVersionId;
}
