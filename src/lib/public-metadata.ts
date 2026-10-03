const CANONICAL_ORIGIN = "https://manage.unetworknodes.io";

type PublicMetadata = {
  title: string;
  description: string;
  twitterDescription?: string;
  path?: string;
};

function setMeta(selector: string, content: string) {
  const element = document.querySelector<HTMLMetaElement>(selector);
  if (element) element.content = content;
}

/**
 * Resolve a site path against the canonical origin.
 *
 * `new URL("//evil.com/", origin)` is authority-relative, so a request for
 * `https://manage.unetworknodes.io//evil.com/` — whose `pathname` is
 * `//evil.com/` — would emit an attacker-controlled canonical and `og:url`.
 * Collapsing the leading slashes keeps every emitted URL on this origin.
 */
function canonicalUrl(path: string) {
  return new URL(path.replace(/^[/\\]+/, "/"), CANONICAL_ORIGIN).toString();
}

/** The landing page's own copy, shared so the URL and the metadata cannot drift. */
export const HOME_METADATA = {
  title: "NodeHub | Operations for Unetwork Node Operators",
  description: "See rewards by node, search your license inventory, follow earnings trends, answer license operator messages, and run a License Pass dispenser from one NodeHub operator console.",
  twitterDescription: "Rewards by node, license inventory, earnings trends, operator messages, and License Pass in one operator console.",
} as const;

/** Keep the public document metadata aligned when a non-hash public route loads. */
export function applyPublicMetadata({ title, description, twitterDescription = description, path = "/" }: PublicMetadata) {
  document.title = title;
  setMeta('meta[name="description"]', description);
  setMeta('meta[property="og:title"]', title);
  setMeta('meta[property="og:description"]', description);
  setMeta('meta[property="og:url"]', canonicalUrl(path));
  setMeta('meta[name="twitter:title"]', title);
  setMeta('meta[name="twitter:description"]', twitterDescription);
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (canonical) canonical.href = canonicalUrl(path);
}
