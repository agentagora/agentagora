/**
 * External link surface for the marketing site.
 *
 * Every link points at the public GitHub repository. (An earlier
 * version routed these to a mailto fallback while the repo was private;
 * that fallback addressed a domain the project does not own and was
 * removed.)
 */

const REPO = "https://github.com/agentagora/agentagora";

export interface MarketingLink {
  /** Display label. */
  label: string;
  /** Resolved href. */
  href: string;
}

export const links = {
  /** "View on GitHub" button. Hero CTA, header nav button, footer item. */
  repo: { label: "View on GitHub", href: REPO },

  /** "GitHub" header nav (compact label variant of repo). */
  repoNav: { label: "GitHub", href: REPO },

  /** Issues link (footer "Status" / "File a bug"). */
  issues: { label: "Issues", href: `${REPO}/issues` },

  /** Discussions. */
  discussions: { label: "Discussions", href: `${REPO}/discussions` },

  /** Docs tree. */
  docs: { label: "Docs", href: `${REPO}/tree/main/docs` },

  /** Manifesto deep link. */
  manifesto: { label: "Manifesto", href: `${REPO}/blob/main/docs/manifesto.md` },
} as const satisfies Record<string, MarketingLink>;
