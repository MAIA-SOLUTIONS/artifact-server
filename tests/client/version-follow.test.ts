/**
 * The review page follows an artifact's newest version unless the reader chose
 * an older one, and it never loses a comment being typed.
 */

import {describe, expect, test} from "vitest";

import {
  clearDraft,
  hasUnsentDraftFor,
  writeDraft,
} from "../../apps/web/src/components/comments/comment-drafts.js";

import {
  addressVersionId,
  decideVersionFollow,
  isFollowingLatest,
} from "../../apps/web/src/review/version-follow.js";

describe("following the newest version", () => {
  test("a page without a version, or on the current one, follows; an older one does not", () => {
    expect.hasAssertions();
    expect(isFollowingLatest(null, "ver_2")).toBe(true);
    expect(isFollowingLatest("ver_2", "ver_2")).toBe(true);
    expect(isFollowingLatest("ver_1", "ver_2")).toBe(false);
  });

  test("a followed page moves to a newer version by itself", () => {
    expect.hasAssertions();
    const base = {
      draftActive: false,
      knownCurrentVersionId: "ver_1",
      latestVersionId: "ver_2",
      offerPending: false,
    };
    expect(decideVersionFollow({...base, selectedVersionId: "ver_1"})).toEqual({kind: "switch"});
    expect(decideVersionFollow({...base, selectedVersionId: null})).toEqual({kind: "switch"});
  });

  test("a reader on an older version is never moved", () => {
    expect.hasAssertions();
    expect(decideVersionFollow({
      draftActive: false,
      knownCurrentVersionId: "ver_2",
      latestVersionId: "ver_3",
      offerPending: false,
      selectedVersionId: "ver_1",
    })).toEqual({kind: "stay"});
  });

  test("nothing changes while the current version is the one already known", () => {
    expect.hasAssertions();
    expect(decideVersionFollow({
      draftActive: true,
      knownCurrentVersionId: "ver_2",
      latestVersionId: "ver_2",
      offerPending: false,
      selectedVersionId: "ver_2",
    })).toEqual({kind: "stay"});
  });

  test("a comment being typed turns the move into an offer", () => {
    expect.hasAssertions();
    expect(decideVersionFollow({
      draftActive: true,
      knownCurrentVersionId: "ver_1",
      latestVersionId: "ver_2",
      offerPending: false,
      selectedVersionId: "ver_1",
    })).toEqual({kind: "offer"});
  });

  test("a pending offer stays an offer when yet another version arrives", () => {
    expect.hasAssertions();
    expect(decideVersionFollow({
      draftActive: false,
      knownCurrentVersionId: "ver_2",
      latestVersionId: "ver_3",
      offerPending: true,
      selectedVersionId: "ver_1",
    })).toEqual({kind: "offer"});
  });

  test("the address keeps no version while following, so a reload opens the newest", () => {
    expect.hasAssertions();
    expect(addressVersionId({currentVersionId: "ver_2", offerPending: false, selectedVersionId: "ver_2"}))
      .toBeNull();
    expect(addressVersionId({currentVersionId: "ver_2", offerPending: false, selectedVersionId: null}))
      .toBeNull();
    expect(addressVersionId({currentVersionId: "ver_2", offerPending: true, selectedVersionId: "ver_1"}))
      .toBeNull();
  });

  test("the address keeps the version a reader chose, and the one of a link still loading", () => {
    expect.hasAssertions();
    expect(addressVersionId({currentVersionId: "ver_2", offerPending: false, selectedVersionId: "ver_1"}))
      .toBe("ver_1");
    expect(addressVersionId({currentVersionId: null, offerPending: false, selectedVersionId: "ver_1"}))
      .toBe("ver_1");
    expect(addressVersionId({currentVersionId: null, offerPending: false, selectedVersionId: null}))
      .toBeNull();
  });
});

describe("detecting a comment being typed", () => {
  test("only a draft with text, by this person, on this artifact counts", () => {
    expect.hasAssertions();
    const context = {artifactId: "art_1", principalId: "member_1", threadId: null, versionId: "ver_1"};
    expect(hasUnsentDraftFor("member_1", "art_1")).toBe(false);
    writeDraft(context, "   ");
    expect(hasUnsentDraftFor("member_1", "art_1")).toBe(false);
    writeDraft(context, "Un début de commentaire");
    expect(hasUnsentDraftFor("member_1", "art_1")).toBe(true);
    expect(hasUnsentDraftFor("member_2", "art_1")).toBe(false);
    expect(hasUnsentDraftFor("member_1", "art_2")).toBe(false);
    writeDraft({...context, threadId: "cmt_1", versionId: "ver_0"}, "Réponse en cours");
    clearDraft(context);
    expect(hasUnsentDraftFor("member_1", "art_1")).toBe(true);
    clearDraft({...context, threadId: "cmt_1", versionId: "ver_0"});
    expect(hasUnsentDraftFor("member_1", "art_1")).toBe(false);
  });
});
