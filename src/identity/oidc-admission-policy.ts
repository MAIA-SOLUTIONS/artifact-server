import {z} from "zod";

import {membershipRoles} from "../core/identity.js";
import type {ExternalIdentityAdmissionPolicy} from
  "../core/installation-identity.js";
import {requireOidcIssuer} from "./oidc-issuer.js";

const autoAdmitSchema = z.enum(["true", "false"]);
const admittedRoleSchema = z.enum([membershipRoles.guest, membershipRoles.member]);
const emailDomainSchema = z.string().max(253).regex(
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u,
);

/** Validate operator settings for browser-only OIDC member admission. */
export function parseOidcAdmissionPolicy(
  issuer: string,
  autoAdmit: string | undefined,
  allowedEmailDomains: string | undefined,
  admittedRole?: string,
): ExternalIdentityAdmissionPolicy | null {
  const enabled = autoAdmitSchema.safeParse(autoAdmit ?? "false");
  if (!enabled.success) {
    throw new Error("ARTIFACT_SERVER_OIDC_AUTO_ADMIT must be exactly true or false.");
  }
  const domains = allowedEmailDomains === undefined ||
      allowedEmailDomains.trim() === ""
    ? []
    : allowedEmailDomains.split(",").map((domain) => domain.trim().toLowerCase());
  if (domains.some((domain) => !emailDomainSchema.safeParse(domain).success)) {
    throw new Error(
      "ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS must contain comma-separated exact hostnames without wildcards.",
    );
  }
  const role = admittedRoleSchema.safeParse(
    admittedRole === undefined || admittedRole.trim() === ""
      ? membershipRoles.member
      : admittedRole.trim(),
  );
  if (!role.success) {
    throw new Error("ARTIFACT_SERVER_OIDC_AUTO_ADMIT_ROLE must be exactly guest or member.");
  }
  if (enabled.data === "false") return null;
  return {
    allowedEmailDomains: domains,
    role: role.data,
    provider: `oidc:${requireOidcIssuer(issuer, "ARTIFACT_SERVER_OIDC_ISSUER")}`,
  };
}
