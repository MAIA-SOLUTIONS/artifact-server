import {useEffect} from "react";

const applicationTitle = "Artifacts";

/** Tab title for the open section: `<section> · Artifacts`, or `Artifacts` alone. */
export function formatDocumentTitle(section: string | null): string {
  const trimmed = section?.trim() ?? "";
  return trimmed === "" ? applicationTitle : `${trimmed} · ${applicationTitle}`;
}

/** Keep the browser tab title in step with what the screen shows. */
export function useDocumentTitle(section: string | null): void {
  useEffect(() => {
    document.title = formatDocumentTitle(section);
  }, [section]);
}
