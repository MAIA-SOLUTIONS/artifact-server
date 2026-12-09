import {
  HtmlViewer,
  type Annotation,
  type ViewerHandle,
} from "@plannotator/ui/components/html-viewer";
import { useCallback, useEffect, useRef, useState } from "react";

import { withBaseHref } from "./base-href.ts";
import {
  outboundLinkMessageSchema,
  outboundLinkProtocols,
} from "./outbound-links.ts";
import {
  bridgeMessageSchema,
  isTypeToCommentOutsideAnnotate,
  viewerModeFor,
} from "./selection-policy.ts";
import {pageLeaseReplyFor, pageLeaseRequestSchema} from "./lease-relay.ts";
import {
  hostMessageSchema,
  reviewAnchorFrom,
  reviewProtocolVersion,
  type FrameMessage,
  type ReviewAnnotation,
  type ReviewInit,
  type ReviewTheme,
} from "./protocol.ts";

interface ReviewSession {
  readonly annotateModeActive: boolean;
  readonly annotations: Annotation[];
  readonly entryPath: string;
  readonly html: string;
  readonly readOnly: boolean;
  readonly supportsAnnotateMode: boolean;
}

/** Project one host thread into the record the viewer paints and numbers. */
function toAnnotation(review: ReviewAnnotation): Annotation {
  const annotation: Annotation = {
    blockId: "",
    createdA: 0,
    endOffset: 0,
    id: review.threadId,
    originalText: review.anchor?.originalText ?? "",
    startOffset: 0,
    text: review.body,
    type: "COMMENT",
  };
  const anchor = review.anchor;
  if (anchor === null) return annotation;
  if (anchor.htmlAnchor !== null) annotation.htmlAnchor = anchor.htmlAnchor;
  if (anchor.htmlAdditionalTargets !== undefined) {
    annotation.htmlAdditionalTargets = anchor.htmlAdditionalTargets;
  }
  return annotation;
}

function sessionFrom(init: ReviewInit): ReviewSession {
  return {
    annotateModeActive: init.annotateModeActive ?? false,
    annotations: init.annotations.map(toAnnotation),
    entryPath: init.entryPath,
    html: withBaseHref(init.html, init.baseHref),
    readOnly: init.readOnly,
    supportsAnnotateMode: init.annotateModeActive !== undefined,
  };
}

/** Adopt the host's palette so the viewer chrome and the sandbox agree. */
function applyTheme(theme: ReviewInit | ReviewTheme): void {
  const root = document.documentElement;
  for (const [token, value] of Object.entries(theme.themeTokens)) {
    root.style.setProperty(token, value);
  }
  root.classList.toggle("light", theme.isLight);
}

/**
 * The review frame: a same-origin document whose only job is to host
 * `@plannotator/ui`'s sandboxed HTML annotation surface and relay its events
 * to the application shell. It holds no credential, makes no request, and
 * learns everything it renders from one validated `as-review-init` message.
 */
export function ReviewFrame(): React.ReactNode {
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const viewerRef = useRef<ViewerHandle | null>(null);
  const annotateModeRef = useRef(false);
  const paintedIdsRef = useRef<ReadonlySet<string>>(new Set<string>());
  const leaseAskerRef = useRef<Window | null>(null);

  annotateModeRef.current = session?.annotateModeActive ?? false;

  useEffect(() => {
    // WHY: registered in the capture phase so it runs before the viewer's own message listener.
    const dropTypeToComment = (event: MessageEvent<unknown>): void => {
      const message = bridgeMessageSchema.safeParse(event.data);
      if (
        message.success
        && isTypeToCommentOutsideAnnotate(message.data.type, annotateModeRef.current)
      ) {
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("message", dropTypeToComment, true);
    return () => window.removeEventListener("message", dropTypeToComment, true);
  }, []);

  const send = useCallback((message: FrameMessage): void => {
    window.parent.postMessage(message, window.location.origin);
  }, []);

  useEffect(() => {
    // WHY: the page's access to its saved data is a lease the host issued, and only the host holds the session that can issue another, so the frame only relays the page's request.
    const relayLeaseRequest = (event: MessageEvent<unknown>): void => {
      const viewerWindow = document.querySelector("iframe")?.contentWindow;
      if (viewerWindow === null || viewerWindow === undefined) return;
      if (event.source !== viewerWindow) return;
      if (!pageLeaseRequestSchema.safeParse(event.data).success) return;
      leaseAskerRef.current = viewerWindow;
      send({type: "as-review-lease-request", v: reviewProtocolVersion});
    };
    window.addEventListener("message", relayLeaseRequest);
    return () => window.removeEventListener("message", relayLeaseRequest);
  }, [send]);

  useEffect(() => {
    // Framed by the application shell or nothing: a top-level review frame has
    // no host to authenticate against, so it never listens and never speaks.
    const framed = window.parent !== window;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== window.parent) return;
      if (event.origin !== window.location.origin) return;
      const parsed = hostMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "as-review-init") {
        applyTheme(message);
        paintedIdsRef.current = new Set(
          message.annotations.map((annotation) => annotation.threadId),
        );
        setSession(sessionFrom(message));
        return;
      }
      if (message.type === "as-review-theme") {
        applyTheme(message);
        return;
      }
      if (message.type === "as-review-lease" || message.type === "as-review-lease-failed") {
        // WHY: the sandboxed page has an opaque origin, which only the "*" target can address; the window is the one that asked.
        leaseAskerRef.current?.postMessage(pageLeaseReplyFor(message), "*");
        leaseAskerRef.current = null;
        return;
      }
      if (message.type === "as-review-annotations") {
        const annotations = message.annotations.map(toAnnotation);
        setSession((current) =>
          current === null ? current : {...current, annotations}
        );
        return;
      }
      if (message.type === "as-review-annotate-mode") {
        setSession((current) =>
          current === null
            ? current
            : {...current, annotateModeActive: message.active}
        );
        return;
      }
      setSelectedThreadId(message.threadId);
    };
    if (framed) {
      window.addEventListener("message", onMessage);
      send({type: "as-review-ready", v: reviewProtocolVersion});
    }
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [send]);

  useEffect(() => {
    const onOutboundLink = (event: MessageEvent<unknown>): void => {
      const fromViewer = Array.from(document.querySelectorAll("iframe"))
        .some((frame) => frame.contentWindow !== null && frame.contentWindow === event.source);
      if (!fromViewer) return;
      const parsed = outboundLinkMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const url = new URL(parsed.data.url);
      if (!outboundLinkProtocols.has(url.protocol)) return;
      window.open(url.href, "_blank", "noopener,noreferrer");
    };
    window.addEventListener("message", onOutboundLink);
    return () => {
      window.removeEventListener("message", onOutboundLink);
    };
  }, []);

  // The viewer paints marks for its initial prop set when the bridge reports
  // ready; every later arrival or removal is reconciled by id so a replaced
  // optimistic annotation leaves no orphan marker behind.
  const annotations = session?.annotations;
  useEffect(() => {
    const viewer = viewerRef.current;
    if (viewer === null || annotations === undefined) return;
    const painted = paintedIdsRef.current;
    const next = new Set(annotations.map((annotation) => annotation.id));
    for (const id of painted) {
      if (!next.has(id)) viewer.removeHighlight(id);
    }
    const added = annotations.filter(
      (annotation) => !painted.has(annotation.id),
    );
    if (added.length > 0) viewer.applySharedAnnotations(added);
    paintedIdsRef.current = next;
  }, [annotations]);

  const handleAdd = useCallback((annotation: Annotation): void => {
    setSession((current) =>
      current === null
        ? current
        : {...current, annotations: [...current.annotations, annotation]}
    );
    send({
      anchor: reviewAnchorFrom(
        annotation.originalText,
        annotation.htmlAnchor,
        annotation.htmlAdditionalTargets,
      ),
      body: annotation.text ?? "",
      originalText: annotation.originalText,
      type: "as-review-submit",
      v: reviewProtocolVersion,
    });
  }, [send]);

  const handleSelect = useCallback((threadId: string | null): void => {
    setSelectedThreadId(threadId);
    send({threadId, type: "as-review-select", v: reviewProtocolVersion});
  }, [send]);

  const handleUnanchored = useCallback((threadIds: string[]): void => {
    send({threadIds, type: "as-review-unanchored", v: reviewProtocolVersion});
  }, [send]);

  const requestAnnotateMode = useCallback((active: boolean): void => {
    send({
      active,
      type: "as-review-annotate-mode-request",
      v: reviewProtocolVersion,
    });
  }, [send]);

  if (session === null) {
    return (
      <p className="p-4 text-sm text-muted-foreground" role="status">
        Waiting for the artifact to load.
      </p>
    );
  }

  return (
    <HtmlViewer
      annotateModeActive={session.annotateModeActive}
      annotations={session.annotations}
      fullViewport
      hideControls
      inputMethod="pinpoint"
      mode={viewerModeFor(session.annotateModeActive)}
      onAddAnnotation={handleAdd}
      onAnnotateModeExit={session.supportsAnnotateMode
        ? () => requestAnnotateMode(false)
        : undefined}
      onAnnotateModeToggle={session.supportsAnnotateMode
        ? () => requestAnnotateMode(!session.annotateModeActive)
        : undefined}
      onSelectAnnotation={handleSelect}
      onUnanchoredChange={handleUnanchored}
      rawHtml={session.html}
      readOnly={session.readOnly}
      ref={viewerRef}
      selectedAnnotationId={selectedThreadId}
      title={`Artifact review: ${session.entryPath}`}
    />
  );
}
