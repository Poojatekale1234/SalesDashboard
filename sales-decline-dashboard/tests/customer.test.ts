/**
 * Unit tests run with a fake database. The read-only checks at the end use the real
 * V2 dataset and are skipped unless RUN_DB_TESTS=1. In PowerShell:
 *   $env:RUN_DB_TESTS="1"; npx vitest run tests/customer.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { NextRequest } from "next/server";
import Papa from "papaparse";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw, coverage, findUnique, count, findMany, lineAggregate } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  coverage: vi.fn(),
  findUnique: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  lineAggregate: vi.fn(),
}));
vi.mock("../src/lib/prisma", () => ({
  prisma: {
    $queryRaw: queryRaw,
    customer: { findUnique },
    order: { aggregate: coverage, count, findMany },
    orderLine: { aggregate: lineAggregate },
  },
}));

import { GET as GET_ORDERS } from "../src/app/api/customers/[id]/orders/route";
import { GET as GET_CHURN } from "../src/app/api/customers/churn/route";
import { GET as GET_LOST } from "../src/app/api/customers/lost/route";
import { GET as GET_NEW } from "../src/app/api/customers/new/route";
import { GET as GET_CUSTOMERS } from "../src/app/api/customers/route";
import { getCustomerGroups } from "../src/services/churn.service";

const Q3 = "year=2026&quarter=3";
const utc = (day: string) => new Date(`${day}T00:00:00.000Z`);

const activity = (
  customerId: string,
  previousOrders: number,
  currentOrders: number,
  previousSales = previousOrders * 100,
  currentSales = currentOrders * 100,
) => ({
  customerId,
  region: "West",
  state: "Gujarat",
  city: "Surat",
  segment: "Retail",
  previousSales: BigInt(previousSales),
  currentSales: BigInt(currentSales),
  previousOrders: BigInt(previousOrders),
  currentOrders: BigInt(currentOrders),
  lastPurchaseDate: "2026-08-01",
});

type Route = (request: NextRequest) => Promise<Response>;

async function call(route: Route, query = "") {
  const response = await route(new NextRequest(`http://localhost/api/customers?${query}`));
  return { status: response.status, body: await response.json() };
}

async function callOrders(id: string, query = "") {
  const request = new NextRequest(`http://localhost/api/customers/x/orders?${query}`);
  const response = await GET_ORDERS(request, { params: Promise.resolve({ id }) });
  return { status: response.status, body: await response.json() };
}

const ids = (customers: { customerId: string }[]) => customers.map((c) => c.customerId);

beforeEach(() => {
  vi.resetAllMocks();
  coverage.mockResolvedValue({
    _min: { invoiceDate: utc("2025-01-01") },
    _max: { invoiceDate: utc("2026-12-28") },
  });
  queryRaw.mockResolvedValue([
    activity("C1", 1, 0, 100, 0),
    activity("C2", 1, 0, 900, 0),
    activity("C3", 0, 2, 0, 300),
    activity("C4", 2, 1, 500, 200),
    activity("C5", 1, 0, 900, 0),
  ]);
});

describe("customer groups", () => {
  it("puts every customer in exactly one group", async () => {
    const groups = await getCustomerGroups({ year: 2026, quarter: 3 });
    expect(ids(groups.lost)).toEqual(["C2", "C5", "C1"]);
    expect(ids(groups.added)).toEqual(["C3"]);
    expect(ids(groups.retained)).toEqual(["C4"]);
  });

  it("counts a fully refunded order as a purchase", async () => {
    queryRaw.mockResolvedValue([activity("C1", 1, 1, 500, 0)]);
    const groups = await getCustomerGroups({ year: 2026, quarter: 3 });
    expect(ids(groups.retained)).toEqual(["C1"]);
    expect(groups.lost).toEqual([]);
  });

  it("passes filters as parameters in one query covering both quarters", async () => {
    await getCustomerGroups({ year: 2026, quarter: 3, region: "We'st" });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const sql = queryRaw.mock.calls[0][0];
    expect(sql.values).toEqual(
      expect.arrayContaining(["Completed", "2026-04-01", "2026-10-01", "We'st"]),
    );
    expect(sql.sql).not.toContain("We'st");
  });
});

describe("GET /api/customers/churn", () => {
  it("divides lost customers by previous customers", async () => {
    const { status, body } = await call(GET_CHURN, Q3);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      previousCustomers: 4,
      currentCustomers: 2,
      lostCustomers: 3,
      newCustomers: 1,
      retainedCustomers: 1,
      churnRate: 75,
      lostSales: 1900,
      newSales: 300,
      warnings: [],
    });
  });

  it("returns a null rate when nobody bought last quarter", async () => {
    queryRaw.mockResolvedValue([activity("C1", 0, 1)]);
    const { body } = await call(GET_CHURN, Q3);
    expect(body.data.churnRate).toBeNull();
  });

  it("warns when the quarter is incomplete", async () => {
    const { body } = await call(GET_CHURN, "year=2026&quarter=4");
    expect(body.data.warnings).toHaveLength(1);
  });
});

describe("GET /api/customers/lost and /new", () => {
  it("ranks lost customers by previous sales and continues ranks across pages", async () => {
    const first = await call(GET_LOST, `${Q3}&limit=2`);
    const second = await call(GET_LOST, `${Q3}&limit=2&page=2`);
    expect(ids(first.body.data.customers)).toEqual(["C2", "C5"]);
    expect(second.body.data.customers).toMatchObject([{ rank: 3, customerId: "C1" }]);
    expect(second.body.data.totalSales).toBe(1900);
    expect(second.body.data.pagination).toEqual({
      currentPage: 2,
      limit: 2,
      totalRecords: 3,
      totalPages: 2,
    });
  });

  it("lists only customers who did not buy last quarter as new", async () => {
    const { body } = await call(GET_NEW, Q3);
    expect(body.data.customers).toMatchObject([{ rank: 1, customerId: "C3", currentSales: 300 }]);
    expect(body.data.totalSales).toBe(300);
  });

  it("returns an empty page past the end", async () => {
    const { status, body } = await call(GET_LOST, `${Q3}&page=99`);
    expect(status).toBe(200);
    expect(body.data.customers).toEqual([]);
  });
});

describe("GET /api/customers", () => {
  it("returns customers with totals and pagination", async () => {
    const profile = { region: "West", state: "Gujarat", city: "Surat", segment: "Retail" };
    queryRaw.mockResolvedValueOnce([{ count: 11n }]).mockResolvedValueOnce([
      {
        customerId: "C1",
        ...profile,
        totalSales: 0n,
        totalOrders: 0n,
        lastPurchaseDate: null,
      },
    ]);
    const { status, body } = await call(GET_CUSTOMERS);
    expect(status).toBe(200);
    expect(body.data.customers).toEqual([
      { customerId: "C1", ...profile, totalSales: 0, totalOrders: 0, lastPurchaseDate: null },
    ]);
    expect(body.data.pagination).toEqual({
      currentPage: 1,
      limit: 10,
      totalRecords: 11,
      totalPages: 2,
    });
  });
});

describe("GET /api/customers/[id]/orders", () => {
  const line = (netSales: number) => ({
    orderLineId: `L${netSales}`,
    productId: "P1",
    quantity: 1,
    listAmount: netSales,
    discountAmount: 0,
    netSales,
    paymentStatus: "Paid",
    product: { productName: "Test", category: "Home" },
  });
  const order = (orderId: string, orderStatus: string, sales: number[]) => ({
    orderId,
    orderStatus,
    orderDate: utc("2026-07-15"),
    invoiceDate: orderStatus === "Completed" ? utc("2026-07-15") : null,
    paymentMethod: "UPI",
    channel: { channel: "Online" },
    orderLines: sales.map(line),
  });

  beforeEach(() => {
    findUnique.mockResolvedValue({
      customerId: "C1",
      state: "Gujarat",
      city: "Surat",
      segment: "Retail",
      region: { region: "West" },
    });
    count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    lineAggregate.mockResolvedValue({ _sum: { netSales: 300 } });
    findMany.mockResolvedValue([
      order("O1", "Completed", [100, 200]),
      order("O2", "Cancelled", [0]),
    ]);
  });

  it("shows cancelled orders but leaves them out of sales", async () => {
    const { status, body } = await callOrders("C1");
    expect(status).toBe(200);
    expect(body.data.customer).toMatchObject({ customerId: "C1", region: "West" });
    expect(body.data.summary).toEqual({ totalOrders: 2, completedOrders: 1, totalSales: 300 });
    expect(body.data.orders).toMatchObject([
      { orderId: "O1", netSales: 300, orderDate: "2026-07-15" },
      { orderId: "O2", orderStatus: "Cancelled", netSales: 0, invoiceDate: null },
    ]);
    expect(body.data.orders[0].lines[0]).toMatchObject({ productName: "Test", netSales: 100 });
  });

  it("returns 404 for an unknown or invalid customer", async () => {
    expect((await callOrders("bad\u0000id")).status).toBe(404);
    expect(findUnique).not.toHaveBeenCalled();
    findUnique.mockResolvedValue(null);
    const { status, body } = await callOrders("C9999");
    expect(status).toBe(404);
    expect(body).toEqual({ success: false, message: "Customer not found" });
  });

  it("rejects invalid paging", async () => {
    expect((await callOrders("C1", "limit=101")).status).toBe(400);
  });
});

describe("failures", () => {
  const routes: [string, Route][] = [
    ["customers", GET_CUSTOMERS],
    ["lost", GET_LOST],
    ["new", GET_NEW],
    ["churn", GET_CHURN],
  ];

  it.each(routes)("%s rejects a misspelled filter", async (_name, route) => {
    const { status, body } = await call(route, "regin=West");
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it.each(routes)("%s hides database errors", async (_name, route) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryRaw.mockRejectedValue(new Error("secret detail"));
    const { status, body } = await call(route);
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("secret");
    log.mockRestore();
  });

  it.each(["page=0", "limit=101", "page=abc", "page=1&page=2"])(
    "customers rejects %s",
    async (query) => expect((await call(GET_CUSTOMERS, query)).status).toBe(400),
  );

  it.each(["quarter=3", "year=2026", "year=2026&quarter=5"])(
    "lost, new and churn reject %s",
    async (query) => {
      for (const route of [GET_LOST, GET_NEW, GET_CHURN]) {
        expect((await call(route, query)).status).toBe(400);
      }
    },
  );
});

// Trimmed because CMD keeps the space in `set RUN_DB_TESTS=1 && ...`.
describe.runIf(process.env.RUN_DB_TESTS?.trim() === "1")(
  "against the V2 dataset in PostgreSQL",
  { timeout: 30_000 },
  () => {
    type Row = Record<string, string>;
    const readCsv = (file: string): Row[] =>
      Papa.parse<Row>(readFileSync(path.join(process.cwd(), "data", file), "utf8"), {
        header: true,
        skipEmptyLines: true,
      }).data;

    let sales: Row[];
    let prisma: typeof import("../src/lib/prisma").prisma;
    let routes: Record<"customers" | "lost" | "new" | "churn" | "rootCauses", Route>;
    let orders: typeof GET_ORDERS;
    const data = async (route: Route, query: string) => {
      const { status, body } = await call(route, query);
      expect(status, query).toBe(200);
      return body.data;
    };

    beforeAll(async () => {
      config({ quiet: true });
      // PostgreSQL itself rejects any write made through these connections.
      process.env.PGOPTIONS = "-c default_transaction_read_only=on";
      vi.doUnmock("../src/lib/prisma");
      vi.resetModules();
      ({ prisma } = await import("../src/lib/prisma"));
      routes = {
        customers: (await import("../src/app/api/customers/route")).GET,
        lost: (await import("../src/app/api/customers/lost/route")).GET,
        new: (await import("../src/app/api/customers/new/route")).GET,
        churn: (await import("../src/app/api/customers/churn/route")).GET,
        rootCauses: (await import("../src/app/api/root-causes/route")).GET,
      };
      orders = (await import("../src/app/api/customers/[id]/orders/route")).GET;
      sales = readCsv("sales_v2.csv");
    });
    afterAll(() => prisma.$disconnect());

    it.each(readCsv("checks/quarter_checks.csv"))("churn matches QA: $filter", async (qa) => {
      const filter = qa.filter === "All" ? "" : `&${qa.filter.replace("product_id=", "productId=")}`;
      const churn = await data(routes.churn, Q3 + filter);
      expect([
        churn.previousCustomers,
        churn.lostCustomers,
        churn.newCustomers,
        -churn.lostSales,
        churn.newSales,
      ]).toEqual(
        [qa.prior_customers, qa.lost_count, qa.new_count, qa.lost, qa.new].map(Number),
      );
    });

    it.each(["", "&region=West", "&channel=Online&segment=Retail"])(
      "churn agrees with the root cause API %s",
      async (filter) => {
        const churn = await data(routes.churn, Q3 + filter);
        const { summary } = await data(routes.rootCauses, Q3 + filter);
        for (const key of ["lostCustomers", "newCustomers", "retainedCustomers", "churnRate"]) {
          expect(churn[key], key).toBe(summary[key]);
        }
      },
    );

    it("lists every lost customer once, ranked as in the CSV", async () => {
      const inQuarter = (from: string, to: string) =>
        sales.filter(
          (s) => s.order_status === "Completed" && s.invoice_date >= from && s.invoice_date < to,
        );
      const current = new Set(inQuarter("2026-07-01", "2026-10-01").map((s) => s.customer_id));
      const expected = new Map<string, number>();
      for (const s of inQuarter("2026-04-01", "2026-07-01")) {
        if (current.has(s.customer_id)) continue;
        expected.set(s.customer_id, (expected.get(s.customer_id) ?? 0) + Number(s.net_sales));
      }
      const listed: { customerId: string; previousSales: number }[] = [];
      for (const page of [1, 2, 3]) {
        listed.push(...(await data(routes.lost, `${Q3}&limit=100&page=${page}`)).customers);
      }
      expect(listed.map((c) => [c.customerId, c.previousSales])).toEqual(
        [...expected].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
      );
    });

    it("customer totals add up to all completed sales", async () => {
      let total = 0;
      for (let page = 1; page <= 20; page++) {
        const { customers, pagination } = await data(routes.customers, `limit=100&page=${page}`);
        expect(pagination.totalRecords).toBe(2000);
        for (const customer of customers) total += customer.totalSales;
      }
      expect(total).toBe(sales.reduce((sum, s) => sum + Number(s.net_sales), 0));
    });

    it("a product filter keeps only its buyers", async () => {
      const buyers = new Set(
        sales
          .filter((s) => s.order_status === "Completed" && s.product_id === "P001")
          .map((s) => s.customer_id),
      );
      const { pagination } = await data(routes.customers, "productId=P001");
      expect(pagination.totalRecords).toBe(buyers.size);
    });

    it("order history matches the CSV for a customer with a cancelled order", async () => {
      const id = sales.find((s) => s.order_status === "Cancelled")!.customer_id;
      const own = sales.filter((s) => s.customer_id === id);
      const response = await orders(new NextRequest("http://localhost/x?limit=100"), {
        params: Promise.resolve({ id }),
      });
      const { summary, orders: listed } = (await response.json()).data;
      expect(summary).toEqual({
        totalOrders: new Set(own.map((s) => s.order_id)).size,
        completedOrders: new Set(
          own.filter((s) => s.order_status === "Completed").map((s) => s.order_id),
        ).size,
        totalSales: own.reduce((sum, s) => sum + Number(s.net_sales), 0),
      });
      expect(listed.flatMap((o: { lines: unknown[] }) => o.lines)).toHaveLength(own.length);
    });
  },
);
