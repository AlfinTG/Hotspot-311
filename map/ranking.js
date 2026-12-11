/**
 * Independent, pure complaint concentration ranking engine.
 * Complexity: O(n + m log m) where n = cases, m = geographic areas.
 * Never depends on DOM, MapLibre, area names, or fixed thresholds.
 */

export const TIER_COLORS = {
  high: "#EF4444",
  mid: "#EAB308",
  low: "#22C55E",
  neutral: "#71717A",
  unavailable: "#71717A",
};

export const TIER_LABELS = {
  high: "High concentration",
  mid: "Moderate concentration",
  low: "Low concentration",
  neutral: "No complaints",
  unavailable: "Data unavailable",
};

/**
 * Rank geographic areas by complaint count using tie-safe tertile classification.
 *
 * @param {Array<{name: string, count: number|null|undefined, open?: number, total?: number, critical?: number}>} areas
 * @returns {{
 *   items: Array<{name: string, count: number|null, rank: number|null, totalRanked: number, tier: string, tierLabel: string, color: string, limitedComparison: boolean}>,
 *   byName: Map<string, object>,
 *   state: "ranked"|"all-equal"|"all-zero"|"single-area"|"unavailable"
 * }}
 */
export function rankAreas(areas) {
  if (!Array.isArray(areas) || !areas.length) {
    return { items: [], byName: new Map(), state: "unavailable" };
  }

  const normalized = areas.map(area => {
    const count = Number.isFinite(area.count) && area.count >= 0 ? area.count : null;
    return { ...area, count };
  });

  const valid = normalized.filter(a => a.count !== null);
  const nonzero = valid.filter(a => a.count > 0);

  if (!valid.length) {
    const items = normalized.map(a => ({
      ...a,
      rank: null,
      totalRanked: 0,
      tier: "unavailable",
      tierLabel: TIER_LABELS.unavailable,
      color: TIER_COLORS.unavailable,
      limitedComparison: true,
    }));
    return { items, byName: new Map(items.map(i => [i.name, i])), state: "unavailable" };
  }

  if (!nonzero.length) {
    const items = normalized.map(a => ({
      ...a,
      rank: null,
      totalRanked: 0,
      tier: a.count === null ? "unavailable" : "neutral",
      tierLabel: a.count === null ? TIER_LABELS.unavailable : TIER_LABELS.neutral,
      color: TIER_COLORS.neutral,
      limitedComparison: true,
    }));
    return { items, byName: new Map(items.map(i => [i.name, i])), state: "all-zero" };
  }

  // Sort nonzero areas descending by count (deterministic tie-break by name).
  const sorted = [...nonzero].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const totalRanked = sorted.length;

  // Check if all nonzero areas have identical positive counts.
  const allEqual = sorted.length > 1 && sorted[0].count === sorted[sorted.length - 1].count;
  const singleArea = sorted.length === 1;

  // Assign competition rank (1, 1, 3...) so equal counts always get the same rank.
  const rankByCount = new Map();
  let currentRank = 1;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i].count < sorted[i - 1].count) {
      currentRank = i + 1;
    }
    if (!rankByCount.has(sorted[i].count)) {
      rankByCount.set(sorted[i].count, currentRank);
    }
  }

  // Tertile cutoffs based on competition rank:
  // For 5 distinct items: ranks 1-2 => high, 3-4 => mid, 5 => low.
  const highCut = Math.ceil(totalRanked / 3);
  const midCut = Math.ceil((2 * totalRanked) / 3);

  const tierByCount = new Map();
  for (const [count, rank] of rankByCount.entries()) {
    let tier;
    if (allEqual) {
      tier = "mid";
    } else if (singleArea) {
      tier = "high";
    } else if (rank <= highCut) {
      tier = "high";
    } else if (rank <= midCut) {
      tier = "mid";
    } else {
      tier = "low";
    }
    tierByCount.set(count, { rank, tier });
  }

  const items = normalized.map(a => {
    if (a.count === null) {
      return {
        ...a,
        rank: null,
        totalRanked,
        tier: "unavailable",
        tierLabel: TIER_LABELS.unavailable,
        color: TIER_COLORS.unavailable,
        limitedComparison: singleArea || allEqual,
      };
    }
    if (a.count === 0) {
      return {
        ...a,
        rank: null,
        totalRanked,
        tier: "neutral",
        tierLabel: TIER_LABELS.neutral,
        color: TIER_COLORS.neutral,
        limitedComparison: singleArea || allEqual,
      };
    }
    const info = tierByCount.get(a.count);
    return {
      ...a,
      rank: info.rank,
      totalRanked,
      tier: info.tier,
      tierLabel: TIER_LABELS[info.tier],
      color: TIER_COLORS[info.tier],
      limitedComparison: singleArea || allEqual,
    };
  });

  const state = singleArea ? "single-area" : allEqual ? "all-equal" : "ranked";
  return { items, byName: new Map(items.map(i => [i.name, i])), state };
}
