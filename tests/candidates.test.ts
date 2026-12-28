import { describe, expect, it } from 'vitest';
import { orderFavoriteCandidates } from '../src/candidates';

const NOW = Date.parse('2026-12-28T12:00:00+09:00');
const daysAgo = (days: number) => new Date(NOW - days * 86400000).toISOString();
const standard = [
  { name: 'ティッシュ', cycleDays: 14 },
  { name: '牛乳', cycleDays: 5 },
  { name: '卵', cycleDays: 7 },
];

describe('orderFavoriteCandidates', () => {
  it('puts items added within 30 days first, newest first, then standard, then older', () => {
    const result = orderFavoriteCandidates({
      fromList: [
        { name: '古いもの', storeId: 's1', at: daysAgo(60) },
        { name: '昨日のもの', storeId: 's1', at: daysAgo(1) },
        { name: '先週のもの', storeId: null, at: daysAgo(7) },
        { name: 'ちょうど30日前', storeId: 's2', at: daysAgo(30) },
      ],
      standard,
      registeredNames: [],
      dismissedNames: [],
      now: NOW,
    });
    expect(result.map((c) => c.name)).toEqual([
      '昨日のもの', '先週のもの', 'ちょうど30日前',
      'ティッシュ', '牛乳', '卵',
      '古いもの',
    ]);
  });

  it('excludes registered and dismissed candidates', () => {
    const result = orderFavoriteCandidates({
      fromList: [
        { name: '登録済み', storeId: 's1', at: daysAgo(1) },
        { name: '消したもの', storeId: 's1', at: daysAgo(1) },
        { name: '残るもの', storeId: 's1', at: daysAgo(1) },
      ],
      standard,
      registeredNames: ['登録済み', '牛乳'],
      dismissedNames: ['消したもの', '卵'],
      now: NOW,
    });
    expect(result.map((c) => c.name)).toEqual(['残るもの', 'ティッシュ']);
  });

  it('dedupes by name keeping the newest store and the standard cycle days', () => {
    const result = orderFavoriteCandidates({
      fromList: [
        { name: '牛乳', storeId: 'old-store', at: daysAgo(40) },
        { name: '牛乳', storeId: 'new-store', at: daysAgo(2) },
        { name: 'マスク', storeId: null, at: daysAgo(3) },
      ],
      standard,
      registeredNames: [],
      dismissedNames: [],
      now: NOW,
    });
    expect(result[0]).toEqual({ name: '牛乳', cycleDays: 5, storeId: 'new-store' });
    expect(result.filter((c) => c.name === '牛乳')).toHaveLength(1);
    // 店未定は空文字で引き継ぎ、標準候補にない品名は目安14日
    expect(result.find((c) => c.name === 'マスク'))
      .toEqual({ name: 'マスク', cycleDays: 14, storeId: '' });
  });

  it('treats an unparseable date as old instead of dropping the candidate', () => {
    const result = orderFavoriteCandidates({
      fromList: [{ name: '日付不明', storeId: 's1', at: 'not-a-date' }],
      standard,
      registeredNames: [],
      dismissedNames: [],
      now: NOW,
    });
    expect(result.map((c) => c.name)).toEqual(['ティッシュ', '牛乳', '卵', '日付不明']);
  });

  it('returns only standard candidates when the list is empty', () => {
    const result = orderFavoriteCandidates({
      fromList: [], standard, registeredNames: [], dismissedNames: [], now: NOW,
    });
    expect(result).toEqual(standard);
  });
});
