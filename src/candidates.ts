export interface FavoriteCandidate {
  name: string;
  cycleDays: number;
  storeId?: string;
}

export interface CandidateSourceItem {
  name: string;
  storeId: string | null;
  /** リストに入れた日時、または買った日時（ISO文字列） */
  at: string;
}

export const CANDIDATE_RECENT_DAYS = 30;
export const CANDIDATE_VISIBLE_LIMIT = 8;

const normalize = (name: string) => name.trim().toLocaleLowerCase('ja-JP');

/**
 * 「候補から選ぶ」の並び順を決める。
 * 直近30日以内にリストへ入れた／買ったものを新しい順に先頭へ、
 * 次に標準候補、最後にそれより古いものを新しい順に置く。
 * 登録済みと×で消した候補は出さない。同じ品名は1件にまとめ、
 * 一番新しい店を引き継ぐ（標準候補にある品名は目安日数も引き継ぐ）。
 */
export function orderFavoriteCandidates(input: {
  fromList: CandidateSourceItem[];
  standard: FavoriteCandidate[];
  registeredNames: string[];
  dismissedNames: string[];
  now?: number;
}): FavoriteCandidate[] {
  const now = input.now ?? Date.now();
  const registered = new Set(input.registeredNames.map(normalize));
  const dismissed = new Set(input.dismissedNames.map(normalize));
  const standardByName = new Map(input.standard.map((c) => [normalize(c.name), c]));

  const latestByName = new Map<string, { candidate: FavoriteCandidate; at: number }>();
  for (const item of input.fromList) {
    const key = normalize(item.name);
    if (!key || registered.has(key) || dismissed.has(key)) continue;
    const parsed = Date.parse(item.at);
    const at = Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
    const existing = latestByName.get(key);
    if (existing && existing.at >= at) continue;
    latestByName.set(key, {
      at,
      candidate: {
        name: item.name,
        cycleDays: standardByName.get(key)?.cycleDays ?? 14,
        storeId: item.storeId ?? '',
      },
    });
  }

  const recentFrom = now - CANDIDATE_RECENT_DAYS * 86400000;
  const byNewest = (a: { at: number }, b: { at: number }) => b.at - a.at;
  const entries = [...latestByName.values()];
  const recent = entries.filter((e) => e.at >= recentFrom).sort(byNewest);
  const older = entries.filter((e) => e.at < recentFrom).sort(byNewest);

  const standard = input.standard.filter((candidate) => {
    const key = normalize(candidate.name);
    return !registered.has(key) && !dismissed.has(key) && !latestByName.has(key);
  });

  return [
    ...recent.map((e) => e.candidate),
    ...standard,
    ...older.map((e) => e.candidate),
  ];
}
