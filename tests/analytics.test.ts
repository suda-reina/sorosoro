import { describe, expect, it } from 'vitest';
import { stripUrlQuery } from '../src/analytics';

describe('analytics URL sanitizing', () => {
  it('removes the invite code from a join link URL', () => {
    expect(stripUrlQuery('https://sorosoro.vercel.app/?join=ABCD1234EF'))
      .toBe('https://sorosoro.vercel.app/');
  });

  it('removes every query parameter and the fragment', () => {
    expect(stripUrlQuery('https://example.test/path?utm_source=x&join=SECRET#top'))
      .toBe('https://example.test/path');
  });

  it('keeps a URL without a query string unchanged', () => {
    expect(stripUrlQuery('https://sorosoro.vercel.app/'))
      .toBe('https://sorosoro.vercel.app/');
  });

  it('handles relative URLs', () => {
    expect(stripUrlQuery('/?join=ABCD1234EF')).toBe('/');
    expect(stripUrlQuery('/privacy.html#top')).toBe('/privacy.html');
  });
});
