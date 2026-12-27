/** Invite-code helpers shared by the settings sheet and link joining. */

export function normalizeInviteCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]/g, '');
}

export function inviteLink(origin: string, inviteCode: string): string {
  return `${origin}/?join=${encodeURIComponent(inviteCode)}`;
}

export interface JoinParam {
  /** The raw join code from the URL (may be empty for a malformed link). */
  code: string;
  /** Query string with the join parameter removed ('' when nothing remains). */
  restSearch: string;
}

/**
 * Read the `join` parameter out of a query string. Returns null when the
 * parameter is absent. The caller is expected to replace the URL with
 * `restSearch` immediately so the code does not linger in browser history.
 */
export function takeJoinParam(search: string): JoinParam | null {
  const params = new URLSearchParams(search);
  if (!params.has('join')) return null;
  const code = params.get('join') ?? '';
  params.delete('join');
  const rest = params.toString();
  return { code, restSearch: rest ? `?${rest}` : '' };
}
