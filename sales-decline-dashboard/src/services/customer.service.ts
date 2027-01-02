import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import type {
  CustomerActivity,
  CustomerGroupList,
  CustomerGroups,
  CustomerList,
  CustomerOrder,
  CustomerOrders,
  CustomerRecord,
} from "../types/customer";
import type { SalesPagination } from "../types/sales";
import type {
  CustomerGroupQuery,
  CustomerListQuery,
  CustomerOrdersQuery,
} from "../validations/customer";
import { getCustomerGroups } from "./churn.service";
import { COMPLETED, dimensionConditions } from "./sales.service";

interface Page {
  page: number;
  limit: number;
}

const toPagination = ({ page, limit }: Page, totalRecords: number): SalesPagination => ({
  currentPage: page,
  limit,
  totalRecords,
  totalPages: Math.ceil(totalRecords / limit),
});

const toIsoDate = (value: Date) => value.toISOString().slice(0, 10);

type CustomerRow = Omit<CustomerRecord, "totalSales" | "totalOrders"> & {
  totalSales: bigint;
  totalOrders: bigint;
};

/**
 * Lists customers by ID with their all-time completed sales.
 * A channel, category or product filter keeps only customers who bought in that slice.
 */
export async function getCustomers(query: CustomerListQuery): Promise<CustomerList> {
  const { page, limit, channel, category, productId, ...profileFilters } = query;
  const salesConditions = [
    Prisma.sql`o.order_status = ${COMPLETED}`,
    ...dimensionConditions({ channel, category, productId }),
  ];
  const needsPurchase = [channel, category, productId].some((value) => value !== undefined);
  const customerConditions = [
    needsPurchase ? Prisma.sql`s.customer_id IS NOT NULL` : Prisma.sql`TRUE`,
    ...dimensionConditions(profileFilters),
  ];

  const matching = Prisma.sql`
    FROM customers c
    JOIN regions r ON r.region_id = c.region_id
    LEFT JOIN (
      SELECT
        o.customer_id,
        SUM(ol.net_sales) AS total_sales,
        COUNT(DISTINCT o.order_id) AS total_orders,
        MAX(o.invoice_date) AS last_purchase
      FROM order_lines ol
      JOIN orders o ON o.order_id = ol.order_id
      JOIN channels ch ON ch.channel_id = o.channel_id
      JOIN products p ON p.product_id = ol.product_id
      WHERE ${Prisma.join(salesConditions, " AND ")}
      GROUP BY o.customer_id
    ) s ON s.customer_id = c.customer_id
    WHERE ${Prisma.join(customerConditions, " AND ")}`;

  const [[{ count }], rows] = await Promise.all([
    prisma.$queryRaw<[{ count: bigint }]>(Prisma.sql`SELECT COUNT(*) AS "count" ${matching}`),
    prisma.$queryRaw<CustomerRow[]>(Prisma.sql`
      SELECT
        c.customer_id AS "customerId",
        r.region AS "region",
        c.state AS "state",
        c.city AS "city",
        c.segment AS "segment",
        COALESCE(s.total_sales, 0)::bigint AS "totalSales",
        COALESCE(s.total_orders, 0)::bigint AS "totalOrders",
        to_char(s.last_purchase, 'YYYY-MM-DD') AS "lastPurchaseDate"
      ${matching}
      ORDER BY c.customer_id
      LIMIT ${limit} OFFSET ${(page - 1) * limit}`),
  ]);

  return {
    customers: rows.map((row) => ({
      ...row,
      totalSales: Number(row.totalSales),
      totalOrders: Number(row.totalOrders),
    })),
    pagination: toPagination(query, Number(count)),
  };
}

function toGroupList(
  groups: CustomerGroups,
  members: CustomerActivity[],
  salesKey: "previousSales" | "currentSales",
  query: Page,
): CustomerGroupList {
  const offset = (query.page - 1) * query.limit;
  return {
    currentPeriod: groups.currentPeriod,
    previousPeriod: groups.previousPeriod,
    totalSales: members.reduce((total, customer) => total + customer[salesKey], 0),
    customers: members
      .slice(offset, offset + query.limit)
      .map((customer, index) => ({ rank: offset + index + 1, ...customer })),
    pagination: toPagination(query, members.length),
    warnings: groups.warnings,
  };
}

/** Customers who bought last quarter but not this one, highest previous sales first. */
export async function getLostCustomers(query: CustomerGroupQuery): Promise<CustomerGroupList> {
  const groups = await getCustomerGroups(query);
  return toGroupList(groups, groups.lost, "previousSales", query);
}

/** Customers who bought this quarter but not last quarter, highest current sales first. */
export async function getNewCustomers(query: CustomerGroupQuery): Promise<CustomerGroupList> {
  const groups = await getCustomerGroups(query);
  return toGroupList(groups, groups.added, "currentSales", query);
}

const orderSelect = {
  orderId: true,
  orderDate: true,
  invoiceDate: true,
  orderStatus: true,
  paymentMethod: true,
  channel: { select: { channel: true } },
  orderLines: {
    select: {
      orderLineId: true,
      productId: true,
      quantity: true,
      listAmount: true,
      discountAmount: true,
      netSales: true,
      paymentStatus: true,
      product: { select: { productName: true, category: true } },
    },
    orderBy: { orderLineId: "asc" },
  },
} satisfies Prisma.OrderSelect;

type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

const toCustomerOrder = ({ orderLines, channel, ...order }: OrderRow): CustomerOrder => ({
  orderId: order.orderId,
  orderDate: toIsoDate(order.orderDate),
  invoiceDate: order.invoiceDate ? toIsoDate(order.invoiceDate) : null,
  orderStatus: order.orderStatus,
  channel: channel.channel,
  paymentMethod: order.paymentMethod,
  netSales:
    order.orderStatus === COMPLETED
      ? orderLines.reduce((total, line) => total + line.netSales, 0)
      : 0,
  lines: orderLines.map(({ product, ...line }) => ({ ...line, ...product })),
});

/** One customer's orders of every status, newest first. Null when the customer does not exist. */
export async function getCustomerOrders(
  customerId: string,
  query: CustomerOrdersQuery,
): Promise<CustomerOrders | null> {
  const customer = await prisma.customer.findUnique({
    where: { customerId },
    select: {
      customerId: true,
      state: true,
      city: true,
      segment: true,
      region: { select: { region: true } },
    },
  });
  if (!customer) return null;

  const completed = { customerId, orderStatus: COMPLETED };
  const [totalOrders, completedOrders, sales, rows] = await Promise.all([
    prisma.order.count({ where: { customerId } }),
    prisma.order.count({ where: completed }),
    prisma.orderLine.aggregate({ where: { order: completed }, _sum: { netSales: true } }),
    prisma.order.findMany({
      where: { customerId },
      select: orderSelect,
      // The unique tie-breaker keeps pages from overlapping.
      orderBy: [{ orderDate: "desc" }, { orderId: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);

  return {
    customer: { ...customer, region: customer.region.region },
    summary: { totalOrders, completedOrders, totalSales: sales._sum.netSales ?? 0 },
    orders: rows.map(toCustomerOrder),
    pagination: toPagination(query, totalOrders),
  };
}
