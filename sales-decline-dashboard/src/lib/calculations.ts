export type PerformanceStatus = "Growth" | "Decline" | "Stable";

export interface Quarter {
  year: number;
  /** 1 to 4 */
  quarter: number;
}

/** Rounds to two decimals. Adding 0 turns -0 into 0. */
export const roundToTwo = (value: number): number => Number(value.toFixed(2)) + 0;

/** `part` as a percentage of `whole`, or null when `whole` is zero. */
export const percentageOf = (part: number, whole: number): number | null =>
  whole === 0 ? null : roundToTwo((part / whole) * 100);

export const percentageChange = (previous: number, current: number): number | null =>
  percentageOf(current - previous, previous);

export function performanceStatus(change: number): PerformanceStatus {
  if (change > 0) return "Growth";
  return change < 0 ? "Decline" : "Stable";
}

export const quarterOf = (date: Date): Quarter => ({
  year: date.getUTCFullYear(),
  quarter: Math.floor(date.getUTCMonth() / 3) + 1,
});

export const previousQuarter = ({ year, quarter }: Quarter): Quarter =>
  quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 };

/** UTC quarter bounds: inclusive start, exclusive end. */
export const quarterBounds = ({ year, quarter }: Quarter) => ({
  start: new Date(Date.UTC(year, (quarter - 1) * 3, 1)),
  endExclusive: new Date(Date.UTC(year, quarter * 3, 1)),
});

/** The latest quarter that has fully ended by the close of `lastDay`. */
export function latestCompleteQuarter(lastDay: Date): Quarter {
  const nextDay = new Date(lastDay);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return previousQuarter(quarterOf(nextDay));
}

export const ROOT_CAUSE_IDS = [
  "lost-customers",
  "new-customers",
  "volume",
  "mix",
  "discounts",
  "returns",
] as const;

export type RootCauseId = (typeof ROOT_CAUSE_IDS)[number];

export type ImpactDirection = "Negative" | "Positive" | "Neutral";

export interface SalesTotals {
  revenue: number;
  /** Units ordered, before returns. */
  quantity: number;
  listAmount: number;
  discountAmount: number;
  returnAmount: number;
}

/** Average list price per ordered unit, unrounded. Null when nothing was ordered. */
export const weightedListPrice = ({ listAmount, quantity }: SalesTotals): number | null =>
  quantity === 0 ? null : listAmount / quantity;

/**
 * Splits a revenue change into six signed INR contributions.
 * Volume, mix, discounts and returns cover retained customers only.
 */
export function calculateContributions(
  lostRevenue: number,
  newRevenue: number,
  previous: SalesTotals,
  current: SalesTotals,
): Record<RootCauseId, number> {
  // Adding 0 turns -0 into 0.
  const volume =
    Math.round((current.quantity - previous.quantity) * (weightedListPrice(previous) ?? 0)) + 0;
  return {
    "lost-customers": 0 - lostRevenue,
    "new-customers": newRevenue,
    volume,
    mix: current.listAmount - previous.listAmount - volume,
    discounts: previous.discountAmount - current.discountAmount,
    returns: previous.returnAmount - current.returnAmount,
  };
}

export function impactDirection(impact: number): ImpactDirection {
  if (impact < 0) return "Negative";
  return impact > 0 ? "Positive" : "Neutral";
}

const directionOrder: Record<ImpactDirection, number> = { Negative: 0, Positive: 1, Neutral: 2 };

/** Largest loss first, then largest gain, then neutral; ties are broken by id. */
export function compareImpacts(
  a: { id: string; impactAmount: number },
  b: { id: string; impactAmount: number },
): number {
  return (
    directionOrder[impactDirection(a.impactAmount)] -
      directionOrder[impactDirection(b.impactAmount)] ||
    Math.abs(b.impactAmount) - Math.abs(a.impactAmount) ||
    (a.id < b.id ? -1 : 1)
  );
}
