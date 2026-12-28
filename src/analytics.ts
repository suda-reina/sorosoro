/**
 * Remove the query string and fragment from a URL before it is sent to
 * Vercel Web Analytics. Invite links carry the invite code in `?join=...`,
 * and that code must never reach the analytics dashboard (or its logs),
 * even if a page view fires before the app strips it from the address bar.
 */
export function stripUrlQuery(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    // Relative URLs (or anything URL() rejects): cut at the first ? or #.
    return url.split(/[?#]/)[0] ?? url;
  }
}
