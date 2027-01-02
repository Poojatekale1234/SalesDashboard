import { Prisma } from "../generated/prisma/client";
import { percentageOf } from "../lib/calculations";
import { prisma } from "../lib/prisma";
import type { ChurnAnalysis, CustomerActivity, CustomerGroups } from "../types/customer";
import type { SalesPeriod } from "../types/sales";
import type { ChurnQuery } from "../validations/customer";
import { COMPLETED, dimensionConditions, resolvePeriods } from "./sales.service";

// PostgreSQL returns SUM and COUNT as bigint.
type ActivityRow = {
  [Key in keyof CustomerActivity]: CustomerActivity[Key] extends number
    ? bigint
    : CustomerActivity[Key];
};

function buildActivitySql(
  query: ChurnQuery,
  current: SalesPeriod,
  previous: SalesPeriod,
): Prisma.Sql {
  // The same conditions cover both quarters, so filters always apply to each equally.
  const conditions = [
    Prisma.sql`o.order_status = ${COMPLETED}`,
    Prisma.sql`o.invoice_date >= ${previous.from}::date`,
    Prisma.sql`o.invoice_date < ${current.toExclusive}::date`,
    ...dimensionConditions(query),
  ];
  // The periods are adjacent, so one boundary date splits them.
  const inCurrent = Prisma.sql`o.invoice_date >= ${current.from}::date`;
  const inPrevious = Prisma.sql`o.invoice_date < ${current.from}::date`;

  return Prisma.sql`
    SELECT
      c.customer_id AS "customerId",
      r.region AS "region",
      c.state AS "state",
      c.city AS "city",
      c.segment AS "segment",
      COALESCE(SUM(ol.net_sales) FILTER (WHERE ${inPrevious}), 0)::bigint AS "previousSales",
      COALESCE(SUM(ol.net_sales) FILTER (WHERE ${inCurrent}), 0)::bigint AS "currentSales",
      COUNT(DISTINCT o.order_id) FILTER (WHERE ${inPrevious}) AS "previousOrders",
      COUNT(DISTINCT o.order_id) FILTER (WHERE ${inCurrent}) AS "currentOrders",
      to_char(MAX(o.invoice_date), 'YYYY-MM-DD') AS "lastPurchaseDate"
    FROM order_lines ol
    JOIN orders o ON o.order_id = ol.order_id
    JOIN customers c ON c.customer_id = o.customer_id
    JOIN regions r ON r.region_id = c.region_id
    JOIN channels ch ON ch.channel_id = o.channel_id
    JOIN products p ON p.product_id = ol.product_id
    WHERE ${Prisma.join(conditions, " AND ")}
    GROUP BY c.customer_id, r.region`;
}

const toActivity = (row: ActivityRow): CustomerActivity => ({
  ...row,
  previousSales: Number(row.previousSales),
  currentSales: Number(row.currentSales),
  previousOrders: Number(row.previousOrders),
  currentOrders: Number(row.currentOrders),
});

/** Highest sales first; ties are broken by customer ID so pages never overlap. */
const bySales =
  (key: "previousSales" | "currentSales") => (a: CustomerActivity, b: CustomerActivity) =>
    b[key] - a[key] || (a.customerId < b.customerId ? -1 : 1);

/**
 * Splits customers into lost, new ("added") and retained for a quarter and the one before it.
 * This is the shared definition for the dashboard and root cause modules.
 *
 * Groups depend on orders, not sales, so a fully refunded order still counts as a purchase.
 * With a channel, category or product filter, "lost" means lost to that slice only.
 */
export async function getCustomerGroups(query: ChurnQuery): Promise<CustomerGroups> {
  const { currentPeriod, previousPeriod, warnings } = await resolvePeriods(query);
  const rows = await prisma.$queryRaw<ActivityRow[]>(
    buildActivitySql(query, currentPeriod, previousPeriod),
  );
  const customers = rows.map(toActivity);

  return {
    currentPeriod,
    previousPeriod,
    warnings,
    lost: customers.filter((c) => c.currentOrders === 0).sort(bySales("previousSales")),
    added: customers.filter((c) => c.previousOrders === 0).sort(bySales("currentSales")),
    retained: customers
      .filter((c) => c.previousOrders > 0 && c.currentOrders > 0)
      .sort(bySales("currentSales")),
  };
}

/** Churn is lost customers divided by everyone who bought in the previous quarter. */
export async function getChurn(query: ChurnQuery): Promise<ChurnAnalysis> {
  const { currentPeriod, previousPeriod, warnings, lost, added, retained } =
    await getCustomerGroups(query);
  const previousCustomers = lost.length + retained.length;

  return {
    currentPeriod,
    previousPeriod,
    previousCustomers,
    currentCustomers: added.length + retained.length,
    lostCustomers: lost.length,
    newCustomers: added.length,
    retainedCustomers: retained.length,
    churnRate: percentageOf(lost.length, previousCustomers),
    lostSales: lost.reduce((total, customer) => total + customer.previousSales, 0),
    newSales: added.reduce((total, customer) => total + customer.currentSales, 0),
    warnings,
  };
}
