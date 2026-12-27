import { describe, expect, it } from 'vitest';
import { inviteLink, normalizeInviteCode, takeJoinParam } from '../src/invite';

describe('invite link helpers', () => {
  it('builds a join link from the current origin', () => {
    expect(inviteLink('https://sorosoro.vercel.app', 'ABCD1234EF'))
      .toBe('https://sorosoro.vercel.app/?join=ABCD1234EF');
  });

  it('url-encodes the code in the link', () => {
    expect(inviteLink('https://example.test', 'a b+c'))
      .toBe('https://example.test/?join=a%20b%2Bc');
  });

  it('extracts the join code and strips it from the query string', () => {
    expect(takeJoinParam('?join=ABCD1234EF')).toEqual({ code: 'ABCD1234EF', restSearch: '' });
    expect(takeJoinParam('?foo=1&join=ABCD1234EF&bar=2'))
      .toEqual({ code: 'ABCD1234EF', restSearch: '?foo=1&bar=2' });
  });

  it('returns null without a join parameter and keeps empty codes visible', () => {
    expect(takeJoinParam('')).toBeNull();
    expect(takeJoinParam('?foo=1')).toBeNull();
    expect(takeJoinParam('?join=')).toEqual({ code: '', restSearch: '' });
  });

  it('normalizes codes the same way the server does', () => {
    expect(normalizeInviteCode(' abcd-1234 ef ')).toBe('ABCD1234EF');
  });
});
