import { Prisma } from "../generated/prisma/client";
import {
  calculateContributions,
  compareImpacts,
  impactDirection,
  percentageChange,
  percentageOf,
  ROOT_CAUSE_IDS,
  roundToTwo,
  weightedListPrice,
  type RootCauseId,
  type SalesTotals,
} from "../lib/calculations";
import { prisma } from "../lib/prisma";
import type {
  RootCause,
  RootCauseAnalysis,
  RootCauseConfidence,
  RootCauseDetails,
  RootCauseSummary,
  SalesPeriod,
} from "../types/sales";
import type { RootCausesQuery } from "../validations/sales";
import { COMPLETED, dimensionConditions, resolvePeriods } from "./sales.service";

type CustomerGroup = "lost" | "new" | "retained";

interface CustomerGroupRow {
  customerGroup: CustomerGroup;
  customers: bigint;
  previousRevenue: bigint;
  currentRevenue: bigint;
  previousQuantity: bigint;
  currentQuantity: bigint;
  previousList: bigint;
  currentList: bigint;
  previousDiscount: bigint;
  currentDiscount: bigint;
  previousReturns: bigint;
  currentReturns: bigint;
}

interface GroupTotals {
  customers: number;
  previous: SalesTotals;
  current: SalesTotals;
}

function buildCustomerGroupSql(
  query: RootCausesQuery,
  current: SalesPeriod,
  previous: SalesPeriod,
): Prisma.Sql {
  const conditions = [
    Prisma.sql`o.order_status = ${COMPLETED}`,
    Prisma.sql`o.invoice_date >= ${previous.from}::date`,
    Prisma.sql`o.invoice_date < ${current.toExclusive}::date`,
    ...dimensionConditions(query),
  ];

  const sums = (column: Prisma.Sql, previousName: Prisma.Sql, currentName: Prisma.Sql) => Prisma.sql`
      COALESCE(SUM(${column}) FILTER (WHERE NOT l.is_current), 0)::bigint AS ${previousName},
      COALESCE(SUM(${column}) FILTER (WHERE l.is_current), 0)::bigint AS ${currentName}`;

  // Filters apply in "lines", before customers are classified.
  // Refunds are totalled per line first, so several refunds cannot repeat a line.
  return Prisma.sql`
    WITH lines AS (
      SELECT
        o.customer_id,
        o.invoice_date >= ${current.from}::date AS is_current,
        ol.net_sales,
        ol.quantity,
        ol.list_amount,
        ol.discount_amount,
        COALESCE(refunds.amount, 0) AS return_amount
      FROM order_lines ol
      JOIN orders o ON o.order_id = ol.order_id
      JOIN customers c ON c.customer_id = o.customer_id
      JOIN regions r ON r.region_id = c.region_id
      JOIN channels ch ON ch.channel_id = o.channel_id
      JOIN products p ON p.product_id = ol.product_id
      LEFT JOIN (
        SELECT order_line_id, SUM(return_amount) AS amount
        FROM returns
        GROUP BY order_line_id
      ) refunds ON refunds.order_line_id = ol.order_line_id
      WHERE ${Prisma.join(conditions, " AND ")}
    ),
    classified AS (
      SELECT
        customer_id,
        CASE
          WHEN bool_and(is_current) THEN 'new'
          WHEN bool_or(is_current) THEN 'retained'
          ELSE 'lost'
        END AS customer_group
      FROM lines
      GROUP BY customer_id
    )
    SELECT
      k.customer_group AS "customerGroup",
      COUNT(DISTINCT l.customer_id) AS "customers",
      ${Prisma.join([
        sums(Prisma.sql`l.net_sales`, Prisma.sql`"previousRevenue"`, Prisma.sql`"currentRevenue"`),
        sums(Prisma.sql`l.quantity`, Prisma.sql`"previousQuantity"`, Prisma.sql`"currentQuantity"`),
        sums(Prisma.sql`l.list_amount`, Prisma.sql`"previousList"`, Prisma.sql`"currentList"`),
        sums(
          Prisma.sql`l.discount_amount`,
          Prisma.sql`"previousDiscount"`,
          Prisma.sql`"currentDiscount"`,
        ),
        sums(
          Prisma.sql`l.return_amount`,
          Prisma.sql`"previousReturns"`,
          Prisma.sql`"currentReturns"`,
        ),
      ])}
    FROM lines l
    JOIN classified k ON k.customer_id = l.customer_id
    GROUP BY k.customer_group`;
}

function toGroupTotals(rows: CustomerGroupRow[], group: CustomerGroup): GroupTotals {
  const row = rows.find((candidate) => candidate.customerGroup === group);
  return {
    customers: Number(row?.customers ?? 0),
    previous: {
      revenue: Number(row?.previousRevenue ?? 0),
      quantity: Number(row?.previousQuantity ?? 0),
      listAmount: Number(row?.previousList ?? 0),
      discountAmount: Number(row?.previousDiscount ?? 0),
      returnAmount: Number(row?.previousReturns ?? 0),
    },
    current: {
      revenue: Number(row?.currentRevenue ?? 0),
      quantity: Number(row?.currentQuantity ?? 0),
      listAmount: Number(row?.currentList ?? 0),
      discountAmount: Number(row?.currentDiscount ?? 0),
      returnAmount: Number(row?.currentReturns ?? 0),
    },
  };
}

const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const count = (value: number) => numberFormat.format(value);
const inr = (value: number) => `INR ${numberFormat.format(Math.abs(value))}`;
const percent = (value: number | null) => (value === null ? "not available" : `${value}%`);

/** "rose from A to B", "fell from A to B" or "stayed at A". */
function movement(previous: number, current: number, format: (value: number) => string): string {
  if (previous === current) return `stayed at ${format(current)}`;
  const verb = current > previous ? "rose" : "fell";
  return `${verb} from ${format(previous)} to ${format(current)}`;
}

interface CauseContext {
  impacts: Record<RootCauseId, number>;
  summary: RootCauseSummary;
  lost: GroupTotals;
  added: GroupTotals;
  retained: GroupTotals;
  /** Period labels such as "2026-Q2". */
  previous: string;
  current: string;
  periodsComplete: boolean;
  isReconciled: boolean;
  isFiltered: boolean;
  /**
   * True when a channel, category or product filter applies, so a customer missing
   * from the slice may still buy elsewhere. Region, state, city and segment are
   * fixed per customer and cannot hide their other purchases.
   */
  isPartialView: boolean;
}

const usesRetainedCustomers = (id: RootCauseId) =>
  id !== "lost-customers" && id !== "new-customers";

/**
 * Confidence rates the amount, never the reason customers behaved as they did.
 * - Needs checking: a period is incomplete, there is nothing to compare, or the
 *   retained-customer causes leave part of the revenue change unexplained.
 * - Likely: volume and mix, which depend on splitting by an average list price.
 * - Confirmed: the rest, which are direct sums of recorded amounts.
 */
function confidenceFor(id: RootCauseId, context: CauseContext): RootCauseConfidence {
  const usesRetained = usesRetainedCustomers(id);
  const hasBaseline = usesRetained
    ? context.summary.retainedCustomers > 0
    : context.summary.previousCustomers > 0;
  if (!context.periodsComplete || !hasBaseline) return "Needs checking";
  if (usesRetained && !context.isReconciled) return "Needs checking";
  return id === "volume" || id === "mix" ? "Likely" : "Confirmed";
}

type CauseText = Pick<RootCause, "explanation" | "suggestedInvestigation">;

const customers = (value: number) => `${count(value)} ${value === 1 ? "customer" : "customers"}`;
const retainedName = (value: number) =>
  value === 1 ? "the one retained customer" : "retained customers";
const retainedOwner = (value: number) =>
  value === 1 ? "the one retained customer's" : "retained customers'";

function rateMovement(previous: number | null, current: number | null): string {
  return previous === current
    ? `stayed at ${percent(current)}`
    : `went from ${percent(previous)} to ${percent(current)}`;
}

const WIDEN_SELECTION =
  "Choose filters or a period with sales in both quarters to measure this cause.";
const NO_AVERAGE_PRICE = "No units were ordered, so an average list price cannot be calculated.";

/** Text for slices that cannot support a cause's usual explanation. */
function emptySliceText(id: RootCauseId, context: CauseContext): CauseText | undefined {
  const { summary, previous, current, isFiltered } = context;
  if (summary.previousCustomers === 0 && summary.currentCustomers === 0) {
    return {
      explanation:
        `No sales data is available ${isFiltered ? "for the selected filters " : ""}` +
        `in ${previous} or ${current}.`,
      suggestedInvestigation: WIDEN_SELECTION,
    };
  }
  if (usesRetainedCustomers(id) && summary.retainedCustomers === 0) {
    return {
      explanation: "No customers purchased in both periods, so there is nothing to compare.",
      suggestedInvestigation: WIDEN_SELECTION,
    };
  }
  return undefined;
}

function lostCustomersText(context: CauseContext): CauseText {
  const { impacts, summary, lost, previous, current, isFiltered, isPartialView } = context;
  const total = summary.previousCustomers;
  if (total === 0) {
    return {
      explanation: `There were no customers in ${previous}, so customer loss cannot be measured.`,
      suggestedInvestigation: WIDEN_SELECTION,
    };
  }
  if (lost.customers === 0) {
    return {
      explanation:
        "No customers were lost during this period. " +
        (total === 1
          ? `The only customer from ${previous}`
          : `All ${customers(total)} from ${previous}`) +
        ` purchased again in ${current}${isPartialView ? " within the selected filters" : ""}.`,
      suggestedInvestigation: "No lost customers to follow up. Keep monitoring repeat purchases.",
    };
  }
  const noCurrentSales =
    summary.currentCustomers === 0
      ? `No sales were recorded in ${current}${isFiltered ? " for the selected filters" : ""}. `
      : "";
  return {
    explanation:
      `${noCurrentSales}${count(lost.customers)} of ${customers(total)} from ${previous} ` +
      `(${percent(summary.churnRate)}) did not purchase in ${current}. Their ${previous} sales were ` +
      `${inr(impacts["lost-customers"])}. ` +
      (isPartialView
        ? "They are absent from the selected filters and may still buy elsewhere in the business. "
        : "") +
      "The data does not show why.",
    suggestedInvestigation:
      lost.customers === 1
        ? "Contact this inactive customer and record their reasons for not purchasing again."
        : "Contact a sample of these inactive customers, starting with the highest spenders, and record their reasons for not purchasing again.",
  };
}

function newCustomersText(context: CauseContext): CauseText {
  const { impacts, summary, added, previous, current, isFiltered, isPartialView } = context;
  const total = summary.currentCustomers;
  if (total === 0) {
    return {
      explanation:
        "No new customers were recorded during this period. " +
        `No sales were recorded in ${current}${isFiltered ? " for the selected filters" : ""}.`,
      suggestedInvestigation: `Check first why no sales were recorded in ${current}.`,
    };
  }
  if (added.customers === 0) {
    return {
      explanation:
        "No new customers were recorded during this period. " +
        (total === 1 ? `The only customer in ${current}` : `All ${customers(total)} in ${current}`) +
        ` had also purchased in ${previous}.`,
      suggestedInvestigation:
        "Check whether customer acquisition activity ran in this period and reached its audience.",
    };
  }
  const isOne = added.customers === 1;
  const noBaseline =
    summary.previousCustomers === 0
      ? ` There were no customers in ${previous} to compare with, so every customer counts as new.`
      : "";
  return {
    explanation:
      `${customers(added.customers)} purchased in ${current} but not in ${previous}, adding ` +
      `${inr(impacts["new-customers"])}.${noBaseline} ` +
      `${isOne ? "This customer" : "Some"} may have purchased before ${previous}` +
      (isPartialView ? ", or outside the selected filters." : "."),
    suggestedInvestigation: isOne
      ? "Ask this customer how they found the business, and track whether they purchase again next quarter."
      : "Ask a sample of these customers how they found the business, and track how many purchase again next quarter.",
  };
}

type CauseDetails = Pick<
  RootCause,
  "title" | "explanation" | "evidence" | "suggestedInvestigation"
>;

const causeDetails: Record<RootCauseId, (context: CauseContext) => CauseDetails> = {
  "lost-customers": (context) => ({
    title: "Lost customers",
    evidence: {
      lostCustomers: context.lost.customers,
      previousCustomers: context.summary.previousCustomers,
      churnRate: context.summary.churnRate,
      lostRevenue: context.lost.previous.revenue,
      shareOfPreviousRevenue: percentageOf(
        context.lost.previous.revenue,
        context.summary.previousRevenue,
      ),
    },
    ...lostCustomersText(context),
  }),

  "new-customers": (context) => ({
    title: "New customers",
    evidence: {
      newCustomers: context.added.customers,
      currentCustomers: context.summary.currentCustomers,
      newRevenue: context.added.current.revenue,
      shareOfCurrentRevenue: percentageOf(
        context.added.current.revenue,
        context.summary.currentRevenue,
      ),
    },
    ...newCustomersText(context),
  }),

  volume: ({ impacts, retained, previous, current }) => {
    const price = weightedListPrice(retained.previous);
    const volumeEffect =
      impacts.volume === 0
        ? "no change in value"
        : `a ${impacts.volume < 0 ? "loss" : "gain"} of ${inr(impacts.volume)}`;
    return {
      title: "Purchase volume",
      explanation:
        price === null
          ? NO_AVERAGE_PRICE
          : `Units ordered by ${retainedName(retained.customers)} ` +
            `${movement(retained.previous.quantity, retained.current.quantity, count)} between ` +
            `${previous} and ${current}. At the ${previous} average list price of ${inr(price)} per ` +
            `unit, that is ${volumeEffect}.`,
      evidence: {
        retainedCustomers: retained.customers,
        previousQuantity: retained.previous.quantity,
        currentQuantity: retained.current.quantity,
        quantityChange: retained.current.quantity - retained.previous.quantity,
        previousAverageListPrice: price === null ? null : roundToTwo(price),
      },
      suggestedInvestigation:
        impacts.volume === 0
          ? "No volume effect to investigate. Keep monitoring units ordered by repeat customers."
          : "Compare orders per retained customer and units per order in both periods to see which one moved.",
    };
  },

  mix: ({ impacts, retained, previous, current }) => {
    const previousPrice = weightedListPrice(retained.previous);
    const currentPrice = weightedListPrice(retained.current);
    const mixEffect =
      impacts.mix === 0
        ? "list value did not change"
        : `list value changed by ${impacts.mix < 0 ? "-" : ""}${inr(impacts.mix)}`;
    return {
      title: "Product mix",
      explanation:
        previousPrice === null || currentPrice === null
          ? NO_AVERAGE_PRICE
          : `The average list price per unit ordered by ${retainedName(retained.customers)} ` +
            `${movement(roundToTwo(previousPrice), roundToTwo(currentPrice), inr)} between ${previous} ` +
            `and ${current}. After removing the volume effect, ${mixEffect}.`,
      evidence: {
        retainedCustomers: retained.customers,
        previousListAmount: retained.previous.listAmount,
        currentListAmount: retained.current.listAmount,
        listAmountChange: retained.current.listAmount - retained.previous.listAmount,
        volumeImpact: impacts.volume,
        mixImpact: impacts.mix,
        previousAverageListPrice: previousPrice === null ? null : roundToTwo(previousPrice),
        currentAverageListPrice: currentPrice === null ? null : roundToTwo(currentPrice),
      },
      suggestedInvestigation:
        impacts.mix === 0
          ? "No mix effect to investigate. Keep monitoring which products repeat customers order."
          : "Compare units by product tier and category for retained customers, then ask repeat buyers about any change in what they chose.",
    };
  },

  discounts: ({ impacts, retained, previous, current }) => {
    const before = retained.previous;
    const after = retained.current;
    const previousRate = percentageOf(before.discountAmount, before.listAmount);
    const currentRate = percentageOf(after.discountAmount, after.listAmount);
    return {
      title: "Discounts",
      explanation:
        before.discountAmount === 0 && after.discountAmount === 0
          ? `No discounts were given to ${retainedName(retained.customers)} in ${previous} or ${current}.`
          : `Discounts given to ${retainedName(retained.customers)} ` +
            `${movement(before.discountAmount, after.discountAmount, inr)} between ${previous} and ` +
            `${current}. As a share of list value they ${rateMovement(previousRate, currentRate)}. ` +
            `Whether they influenced purchases is not shown by the data.`,
      evidence: {
        retainedCustomers: retained.customers,
        previousDiscountAmount: before.discountAmount,
        currentDiscountAmount: after.discountAmount,
        previousDiscountRate: previousRate,
        currentDiscountRate: currentRate,
      },
      suggestedInvestigation:
        impacts.discounts === 0
          ? "No discount effect to investigate. Keep monitoring discounts given to repeat customers."
          : "Review the largest discounts by promotion and test whether a smaller discount keeps the same orders.",
    };
  },

  returns: ({ impacts, retained, previous, current }) => {
    const before = retained.previous;
    const after = retained.current;
    const previousRate = percentageOf(before.returnAmount, before.listAmount);
    const currentRate = percentageOf(after.returnAmount, after.listAmount);
    return {
      title: "Returns",
      explanation:
        before.returnAmount === 0 && after.returnAmount === 0
          ? `No refunds were recorded on ${retainedOwner(retained.customers)} orders from ${previous} or ${current}.`
          : `Refunds on ${retainedOwner(retained.customers)} orders ` +
            `${movement(before.returnAmount, after.returnAmount, inr)} between ${previous} and ` +
            `${current}, counted in the quarter the order was invoiced. As a share of list value they ` +
            `${rateMovement(previousRate, currentRate)}.`,
      evidence: {
        retainedCustomers: retained.customers,
        previousReturnAmount: before.returnAmount,
        currentReturnAmount: after.returnAmount,
        previousReturnRate: previousRate,
        currentReturnRate: currentRate,
      },
      suggestedInvestigation:
        impacts.returns === 0
          ? "No refund effect to investigate. Keep monitoring refunds on repeat customers' orders."
          : "Group refunds by product and recorded return reason, then inspect a sample of the most returned products.",
    };
  },
};

function toCause(id: RootCauseId, context: CauseContext): RootCause {
  const { title, explanation, evidence, suggestedInvestigation } = {
    ...causeDetails[id](context),
    ...emptySliceText(id, context),
  };
  const impactAmount = context.impacts[id];
  return {
    id,
    title,
    impactAmount,
    direction: impactDirection(impactAmount),
    confidence: confidenceFor(id, context),
    explanation,
    evidence,
    suggestedInvestigation,
  };
}

/** Explains a quarter's revenue change as six contributions, for one filtered slice. */
export async function getRootCauses(query: RootCausesQuery): Promise<RootCauseAnalysis> {
  const { currentPeriod, previousPeriod, warnings } = await resolvePeriods(query);
  const rows = await prisma.$queryRaw<CustomerGroupRow[]>(
    buildCustomerGroupSql(query, currentPeriod, previousPeriod),
  );

  const lost = toGroupTotals(rows, "lost");
  const added = toGroupTotals(rows, "new");
  const retained = toGroupTotals(rows, "retained");

  const previousRevenue = lost.previous.revenue + retained.previous.revenue;
  const currentRevenue = added.current.revenue + retained.current.revenue;
  const previousCustomers = lost.customers + retained.customers;
  const summary: RootCauseSummary = {
    previousRevenue,
    currentRevenue,
    revenueChange: currentRevenue - previousRevenue,
    percentageChange: percentageChange(previousRevenue, currentRevenue),
    previousCustomers,
    currentCustomers: added.customers + retained.customers,
    lostCustomers: lost.customers,
    newCustomers: added.customers,
    retainedCustomers: retained.customers,
    churnRate: percentageOf(lost.customers, previousCustomers),
  };

  const impacts = calculateContributions(
    lost.previous.revenue,
    added.current.revenue,
    retained.previous,
    retained.current,
  );
  const explainedChange = Object.values(impacts).reduce((total, impact) => total + impact, 0);
  const unexplainedChange = summary.revenueChange - explainedChange;
  const isReconciled = unexplainedChange === 0;

  const { year: _year, quarter: _quarter, ...filters } = query;
  const context: CauseContext = {
    impacts,
    summary,
    lost,
    added,
    retained,
    previous: previousPeriod.label,
    current: currentPeriod.label,
    periodsComplete: currentPeriod.isComplete && previousPeriod.isComplete,
    isReconciled,
    isFiltered: Object.values(filters).some((value) => value !== undefined),
    isPartialView: [query.channel, query.category, query.productId].some(
      (value) => value !== undefined,
    ),
  };

  return {
    currentPeriod,
    previousPeriod,
    summary,
    causes: ROOT_CAUSE_IDS.map((id) => toCause(id, context)).sort(compareImpacts),
    reconciliation: { explainedChange, unexplainedChange, isReconciled },
    warnings: isReconciled
      ? warnings
      : [
          ...warnings,
          `The six causes leave ${unexplainedChange < 0 ? "-" : ""}${inr(unexplainedChange)} of the revenue change unexplained. Check that net sales equal list amount minus discounts and refunds.`,
        ],
  };
}

/** One cause from the same analysis, so it always matches the full list. */
export async function getRootCause(
  id: RootCauseId,
  query: RootCausesQuery,
): Promise<RootCauseDetails> {
  const { currentPeriod, previousPeriod, summary, causes, reconciliation, warnings } =
    await getRootCauses(query);
  const cause = causes.find((candidate) => candidate.id === id);
  if (!cause) throw new Error(`Root cause ${id} was not calculated`);
  return { currentPeriod, previousPeriod, summary, cause, reconciliation, warnings };
}
