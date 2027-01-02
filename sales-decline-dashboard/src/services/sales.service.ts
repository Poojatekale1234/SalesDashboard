import { Prisma } from "../generated/prisma/client";
import {
  latestCompleteQuarter,
  percentageChange,
  percentageOf,
  performanceStatus,
  previousQuarter,
  quarterBounds,
  type Quarter,
} from "../lib/calculations";
import { prisma } from "../lib/prisma";
import type {
  SalesAnalysis,
  SalesGroupBy,
  SalesList,
  SalesMetrics,
  SalesPeriod,
  SalesRecord,
  TopDeclines,
} from "../types/sales";
import type {
  RootCausesQuery,
  SalesAnalysisQuery,
  SalesListQuery,
  TopDeclinesQuery,
} from "../validations/sales";

const salesSelect = {
  orderLineId: true,
  orderId: true,
  quantity: true,
  listAmount: true,
  discountAmount: true,
  netSales: true,
  paymentStatus: true,
  order: {
    select: {
      orderDate: true,
      invoiceDate: true,
      orderStatus: true,
      customerId: true,
      channel: { select: { channel: true } },
      customer: {
        select: {
          state: true,
          city: true,
          segment: true,
          region: { select: { region: true } },
        },
      },
    },
  },
  product: {
    select: {
      productId: true,
      productName: true,
      category: true,
      productTier: true,
      unitPrice: true,
    },
  },
} satisfies Prisma.OrderLineSelect;

type SalesRow = Prisma.OrderLineGetPayload<{ select: typeof salesSelect }>;

const toUtcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const toIsoDate = (value: Date) => value.toISOString().slice(0, 10);

// Prisma ignores undefined values, so omitted filters add no condition.
function buildWhere(query: SalesListQuery): Prisma.OrderLineWhereInput {
  return {
    productId: query.productId,
    product: { category: query.category },
    order: {
      orderStatus: query.orderStatus,
      customerId: query.customerId,
      orderDate: {
        gte: query.from ? toUtcDate(query.from) : undefined,
        lt: query.toExclusive ? toUtcDate(query.toExclusive) : undefined,
      },
      channel: { channel: query.channel },
      customer: {
        state: query.state,
        city: query.city,
        segment: query.segment,
        region: { region: query.region },
      },
    },
  };
}

function buildOrderBy({
  sortBy,
  sortOrder,
}: SalesListQuery): Prisma.OrderLineOrderByWithRelationInput[] {
  const primary: Prisma.OrderLineOrderByWithRelationInput =
    sortBy === "orderDate"
      ? { order: { orderDate: sortOrder } }
      : { [sortBy]: sortOrder };
  // The unique tie-breaker keeps pages from overlapping.
  return [primary, { orderLineId: "asc" }];
}

function toSalesRecord({ order, product, ...line }: SalesRow): SalesRecord {
  return {
    orderLineId: line.orderLineId,
    orderId: line.orderId,
    orderDate: toIsoDate(order.orderDate),
    invoiceDate: order.invoiceDate ? toIsoDate(order.invoiceDate) : null,
    orderStatus: order.orderStatus,
    customerId: order.customerId,
    region: order.customer.region.region,
    state: order.customer.state,
    city: order.customer.city,
    segment: order.customer.segment,
    channel: order.channel.channel,
    productId: product.productId,
    productName: product.productName,
    category: product.category,
    productTier: product.productTier,
    quantity: line.quantity,
    unitPrice: product.unitPrice,
    listAmount: line.listAmount,
    discountAmount: line.discountAmount,
    netSales: line.netSales,
    paymentStatus: line.paymentStatus,
  };
}

/** Lists order lines of every status, one page at a time. */
export async function getSales(query: SalesListQuery): Promise<SalesList> {
  const { page, limit } = query;
  const where = buildWhere(query);

  const [totalRecords, rows] = await Promise.all([
    prisma.orderLine.count({ where }),
    prisma.orderLine.findMany({
      where,
      select: salesSelect,
      orderBy: buildOrderBy(query),
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  return {
    sales: rows.map(toSalesRecord),
    pagination: {
      currentPage: page,
      limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / limit),
    },
  };
}

// Only orders with this status count towards analytical figures.
export const COMPLETED = "Completed";

// Whitelist: group columns can only ever come from these fixed fragments.
const groupColumns: Record<SalesGroupBy, { id: Prisma.Sql; name: Prisma.Sql }> = {
  region: { id: Prisma.sql`r.region`, name: Prisma.sql`r.region` },
  product: { id: Prisma.sql`p.product_id`, name: Prisma.sql`p.product_name` },
  category: { id: Prisma.sql`p.category`, name: Prisma.sql`p.category` },
  channel: { id: Prisma.sql`ch.channel`, name: Prisma.sql`ch.channel` },
  segment: { id: Prisma.sql`c.segment`, name: Prisma.sql`c.segment` },
  state: { id: Prisma.sql`c.state`, name: Prisma.sql`c.state` },
  city: { id: Prisma.sql`c.city`, name: Prisma.sql`c.city` },
};

// PostgreSQL returns SUM and COUNT as bigint; SUM over no rows is null.
type Aggregate = bigint | null;

interface AnalysisRow {
  isSummary: boolean;
  groupId: string | null;
  groupName: string | null;
  previousRevenue: Aggregate;
  currentRevenue: Aggregate;
  previousCost: Aggregate;
  currentCost: Aggregate;
  previousQuantity: Aggregate;
  currentQuantity: Aggregate;
  previousOrders: Aggregate;
  currentOrders: Aggregate;
  previousCustomers: Aggregate;
  currentCustomers: Aggregate;
}

interface Coverage {
  first: Date | null;
  last: Date | null;
}

async function getCoverage(): Promise<Coverage> {
  const { _min, _max } = await prisma.order.aggregate({
    where: { orderStatus: COMPLETED },
    _min: { invoiceDate: true },
    _max: { invoiceDate: true },
  });
  return { first: _min.invoiceDate, last: _max.invoiceDate };
}

function toPeriod(quarter: Quarter, { first, last }: Coverage): SalesPeriod {
  const { start, endExclusive } = quarterBounds(quarter);
  const lastDay = new Date(endExclusive);
  lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  return {
    ...quarter,
    label: `${quarter.year}-Q${quarter.quarter}`,
    from: toIsoDate(start),
    toExclusive: toIsoDate(endExclusive),
    isComplete: first !== null && last !== null && first <= start && last >= lastDay,
  };
}

function completenessWarnings(periods: SalesPeriod[], { first, last }: Coverage): string[] {
  const available =
    first && last
      ? `Sales data is available from ${toIsoDate(first)} to ${toIsoDate(last)}.`
      : "No sales data is available.";
  return periods
    .filter((period) => !period.isComplete)
    .map((period) => `${period.label} is incomplete. ${available} Compare with caution.`);
}

/**
 * One parameterized condition per supplied filter. Expects the table aliases
 * r (regions), c (customers), ch (channels) and p (products).
 */
export function dimensionConditions(query: RootCausesQuery): Prisma.Sql[] {
  const filters: [column: Prisma.Sql, value: string | undefined][] = [
    [Prisma.sql`r.region`, query.region],
    [Prisma.sql`c.state`, query.state],
    [Prisma.sql`c.city`, query.city],
    [Prisma.sql`ch.channel`, query.channel],
    [Prisma.sql`p.category`, query.category],
    [Prisma.sql`p.product_id`, query.productId],
    [Prisma.sql`c.segment`, query.segment],
    [Prisma.sql`c.customer_id`, query.customerId],
  ];
  return filters
    .filter(([, value]) => value !== undefined)
    .map(([column, value]) => Prisma.sql`${column} = ${value}`);
}

function buildAnalysisSql(
  query: SalesAnalysisQuery,
  current: SalesPeriod,
  previous: SalesPeriod,
): Prisma.Sql {
  const conditions = [
    Prisma.sql`o.order_status = ${COMPLETED}`,
    Prisma.sql`o.invoice_date >= ${previous.from}::date`,
    Prisma.sql`o.invoice_date < ${current.toExclusive}::date`,
    ...dimensionConditions(query),
  ];

  const group = query.groupBy && groupColumns[query.groupBy];
  const groupSelect = group
    ? Prisma.sql`GROUPING(${group.id}) = 1 AS "isSummary", ${group.id} AS "groupId", ${group.name} AS "groupName"`
    : Prisma.sql`TRUE AS "isSummary", NULL AS "groupId", NULL AS "groupName"`;
  // The empty set is the overall row, so its distinct counts are never summed from groups.
  const groupingSets = group
    ? Prisma.sql`GROUP BY GROUPING SETS ((), (${group.id}, ${group.name}))`
    : Prisma.empty;

  // The periods are adjacent, so one boundary date splits them.
  const inCurrent = Prisma.sql`o.invoice_date >= ${current.from}::date`;
  const inPrevious = Prisma.sql`o.invoice_date < ${current.from}::date`;

  return Prisma.sql`
    SELECT
      ${groupSelect},
      SUM(ol.net_sales) FILTER (WHERE ${inPrevious}) AS "previousRevenue",
      SUM(ol.net_sales) FILTER (WHERE ${inCurrent}) AS "currentRevenue",
      SUM(ol.cost_amount) FILTER (WHERE ${inPrevious}) AS "previousCost",
      SUM(ol.cost_amount) FILTER (WHERE ${inCurrent}) AS "currentCost",
      SUM(ol.quantity) FILTER (WHERE ${inPrevious}) AS "previousQuantity",
      SUM(ol.quantity) FILTER (WHERE ${inCurrent}) AS "currentQuantity",
      COUNT(DISTINCT o.order_id) FILTER (WHERE ${inPrevious}) AS "previousOrders",
      COUNT(DISTINCT o.order_id) FILTER (WHERE ${inCurrent}) AS "currentOrders",
      COUNT(DISTINCT o.customer_id) FILTER (WHERE ${inPrevious}) AS "previousCustomers",
      COUNT(DISTINCT o.customer_id) FILTER (WHERE ${inCurrent}) AS "currentCustomers"
    FROM order_lines ol
    JOIN orders o ON o.order_id = ol.order_id
    JOIN customers c ON c.customer_id = o.customer_id
    JOIN regions r ON r.region_id = c.region_id
    JOIN channels ch ON ch.channel_id = o.channel_id
    JOIN products p ON p.product_id = ol.product_id
    WHERE ${Prisma.join(conditions, " AND ")}
    ${groupingSets}`;
}

function toMetrics(row?: AnalysisRow): SalesMetrics {
  const previousRevenue = Number(row?.previousRevenue ?? 0);
  const currentRevenue = Number(row?.currentRevenue ?? 0);
  const previousGrossProfit = previousRevenue - Number(row?.previousCost ?? 0);
  const currentGrossProfit = currentRevenue - Number(row?.currentCost ?? 0);
  const revenueChange = currentRevenue - previousRevenue;
  return {
    previousRevenue,
    currentRevenue,
    revenueChange,
    percentageChange: percentageChange(previousRevenue, currentRevenue),
    previousOrders: Number(row?.previousOrders ?? 0),
    currentOrders: Number(row?.currentOrders ?? 0),
    previousCustomers: Number(row?.previousCustomers ?? 0),
    currentCustomers: Number(row?.currentCustomers ?? 0),
    previousQuantity: Number(row?.previousQuantity ?? 0),
    currentQuantity: Number(row?.currentQuantity ?? 0),
    previousGrossProfit,
    currentGrossProfit,
    previousGrossMargin: percentageOf(previousGrossProfit, previousRevenue),
    currentGrossMargin: percentageOf(currentGrossProfit, currentRevenue),
    status: performanceStatus(revenueChange),
  };
}

/** Picks the requested quarter, or the latest complete one, and the quarter before it. */
export async function resolvePeriods({
  year,
  quarter,
}: {
  year?: number;
  quarter?: number;
}): Promise<Pick<SalesAnalysis, "currentPeriod" | "previousPeriod" | "warnings">> {
  const coverage = await getCoverage();
  const selected: Quarter =
    year !== undefined && quarter !== undefined
      ? { year, quarter }
      : latestCompleteQuarter(coverage.last ?? new Date());
  const currentPeriod = toPeriod(selected, coverage);
  const previousPeriod = toPeriod(previousQuarter(selected), coverage);
  return {
    currentPeriod,
    previousPeriod,
    warnings: completenessWarnings([currentPeriod, previousPeriod], coverage),
  };
}

/** Compares a quarter with the one before it, overall and optionally per group. */
export async function getSalesAnalysis(query: SalesAnalysisQuery): Promise<SalesAnalysis> {
  const { currentPeriod, previousPeriod, warnings } = await resolvePeriods(query);

  const rows = await prisma.$queryRaw<AnalysisRow[]>(
    buildAnalysisSql(query, currentPeriod, previousPeriod),
  );

  return {
    groupBy: query.groupBy ?? null,
    currentPeriod,
    previousPeriod,
    summary: toMetrics(rows.find((row) => row.isSummary)),
    breakdown: rows
      .filter((row) => !row.isSummary)
      .map((row) => ({
        groupId: row.groupId ?? "",
        groupName: row.groupName ?? "",
        ...toMetrics(row),
      }))
      .sort((a, b) => a.revenueChange - b.revenueChange || (a.groupId < b.groupId ? -1 : 1)),
    warnings,
  };
}

/** Ranks the declining groups by revenue lost. */
export async function getTopDeclines({
  limit,
  ...query
}: TopDeclinesQuery): Promise<TopDeclines> {
  const { currentPeriod, previousPeriod, breakdown, warnings } = await getSalesAnalysis(query);

  // The breakdown is already ordered by largest loss, then groupId.
  const declining = breakdown.filter((group) => group.status === "Decline");
  const totalDeclineAmount = declining.reduce((total, group) => total - group.revenueChange, 0);

  return {
    groupBy: query.groupBy,
    currentPeriod,
    previousPeriod,
    totalDecliningGroups: declining.length,
    totalDeclineAmount,
    limit,
    declines: declining.slice(0, limit).map((group, index) => ({
      rank: index + 1,
      groupId: group.groupId,
      groupName: group.groupName,
      previousRevenue: group.previousRevenue,
      currentRevenue: group.currentRevenue,
      revenueChange: group.revenueChange,
      declineAmount: -group.revenueChange,
      percentageChange: group.percentageChange,
      contributionPercentage: percentageOf(-group.revenueChange, totalDeclineAmount),
      previousOrders: group.previousOrders,
      currentOrders: group.currentOrders,
      previousCustomers: group.previousCustomers,
      currentCustomers: group.currentCustomers,
      status: group.status,
    })),
    warnings,
  };
}
