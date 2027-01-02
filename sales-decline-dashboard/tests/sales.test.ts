import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { count, findMany, aggregate, queryRaw } = vi.hoisted(() => ({
  count: vi.fn(),
  findMany: vi.fn(),
  aggregate: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("../src/lib/prisma", () => ({
  prisma: { orderLine: { count, findMany }, order: { aggregate }, $queryRaw: queryRaw },
}));

import { GET as GET_ROOT_CAUSE } from "../src/app/api/root-causes/[id]/route";
import { GET as GET_ROOT_CAUSES } from "../src/app/api/root-causes/route";
import { GET as GET_ANALYSIS } from "../src/app/api/sales/analysis/route";
import { GET } from "../src/app/api/sales/route";
import { GET as GET_TOP_DECLINES } from "../src/app/api/sales/top-declines/route";
import {
  calculateContributions,
  compareImpacts,
  latestCompleteQuarter,
  percentageChange,
  performanceStatus,
  previousQuarter,
  quarterBounds,
  roundToTwo,
  weightedListPrice,
  type SalesTotals,
} from "../src/lib/calculations";

const row = {
  orderLineId: "L1",
  orderId: "O1",
  quantity: 2,
  listAmount: 1000,
  discountAmount: 100,
  netSales: 700, // 200 was refunded
  paymentStatus: "Partial refund",
  order: {
    orderDate: new Date("2026-07-15T00:00:00.000Z"),
    invoiceDate: null,
    orderStatus: "Completed",
    customerId: "C1",
    channel: { channel: "Online" },
    customer: {
      state: "Gujarat",
      city: "Surat",
      segment: "Retail",
      region: { region: "West" },
    },
  },
  product: {
    productId: "P001",
    productName: "Test product",
    category: "Home",
    productTier: "Plus",
    unitPrice: 500,
  },
};

async function get(query = "") {
  const response = await GET(new NextRequest(`http://localhost/api/sales${query}`));
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  vi.resetAllMocks();
  count.mockResolvedValue(25);
  findMany.mockResolvedValue([row]);
});

describe("GET /api/sales", () => {
  describe("pagination", () => {
    it("uses page 1, limit 10 and newest first by default", async () => {
      const { status, body } = await get();

      expect(status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.message).toBe("Sales fetched successfully");
      expect(body.data.pagination).toEqual({
        currentPage: 1,
        limit: 10,
        totalRecords: 25,
        totalPages: 3,
      });
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 0,
          take: 10,
          orderBy: [{ order: { orderDate: "desc" } }, { orderLineId: "asc" }],
        }),
      );
    });

    it("skips the first page when page 2 is requested", async () => {
      const { body } = await get("?page=2&limit=20");

      expect(body.data.pagination).toMatchObject({ currentPage: 2, limit: 20, totalPages: 2 });
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 20 }));
    });

    it("returns 200 with an empty list when nothing matches", async () => {
      count.mockResolvedValue(0);
      findMany.mockResolvedValue([]);

      const { status, body } = await get("?region=Nowhere");

      expect(status).toBe(200);
      expect(body.data).toEqual({
        sales: [],
        pagination: { currentPage: 1, limit: 10, totalRecords: 0, totalPages: 0 },
      });
    });
  });

  it("flattens each row without subtracting the refund again", async () => {
    const { body } = await get();

    expect(body.data.sales).toEqual([
      {
        orderLineId: "L1",
        orderId: "O1",
        orderDate: "2026-07-15",
        invoiceDate: null,
        orderStatus: "Completed",
        customerId: "C1",
        region: "West",
        state: "Gujarat",
        city: "Surat",
        segment: "Retail",
        channel: "Online",
        productId: "P001",
        productName: "Test product",
        category: "Home",
        productTier: "Plus",
        quantity: 2,
        unitPrice: 500,
        listAmount: 1000,
        discountAmount: 100,
        netSales: 700,
        paymentStatus: "Partial refund",
      },
    ]);
  });

  describe("filters", () => {
    it("filters by region only", async () => {
      await get("?region=West");

      // toEqual ignores undefined, so this also proves no other filter is set.
      expect(findMany.mock.calls[0][0].where).toEqual({
        product: {},
        order: { orderDate: {}, channel: {}, customer: { region: { region: "West" } } },
      });
    });

    it("combines every filter and counts with the same conditions", async () => {
      await get(
        "?region=West&state=Gujarat&city=Surat&channel=Online&category=Home&productId=P001" +
          "&segment=Retail&customerId=C1&orderStatus=Completed&from=2026-07-01&toExclusive=2026-10-01",
      );

      const { where } = findMany.mock.calls[0][0];
      expect(where).toEqual({
        productId: "P001",
        product: { category: "Home" },
        order: {
          orderStatus: "Completed",
          customerId: "C1",
          orderDate: {
            gte: new Date("2026-07-01T00:00:00.000Z"),
            lt: new Date("2026-10-01T00:00:00.000Z"),
          },
          channel: { channel: "Online" },
          customer: {
            state: "Gujarat",
            city: "Surat",
            segment: "Retail",
            region: { region: "West" },
          },
        },
      });
      expect(count).toHaveBeenCalledWith({ where });
    });
  });

  it.each(["netSales", "quantity"])("sorts by %s with a tie-breaker", async (field) => {
    await get(`?sortBy=${field}&sortOrder=asc`);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ [field]: "asc" }, { orderLineId: "asc" }] }),
    );
  });

  it.each([
    ["page below 1", "?page=0", "page"],
    ["negative page", "?page=-1", "page"],
    ["non-numeric page", "?page=abc", "page"],
    ["decimal page", "?page=1.5", "page"],
    ["page beyond the safe range", "?page=99999999999", "page"],
    ["limit below 1", "?limit=0", "limit"],
    ["limit above 100", "?limit=101", "limit"],
    ["unknown sort field", "?sortBy=city", "sortBy"],
    ["unknown sort order", "?sortOrder=up", "sortOrder"],
    ["impossible date", "?from=2026-02-30", "from"],
    ["wrong date format", "?toExclusive=01-07-2026", "toExclusive"],
    ["year zero", "?from=0000-01-01", "from"],
    ["from after toExclusive", "?from=2026-10-01&toExclusive=2026-07-01", "from"],
    ["from equal to toExclusive", "?from=2026-07-01&toExclusive=2026-07-01", "from"],
    ["empty filter", "?region=", "region"],
    ["NUL character", "?city=%00", "city"],
    ["misspelled parameter", "?regoin=West", "query"],
  ])("returns 400 for %s", async (_name, query, field) => {
    const { status, body } = await get(query);

    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, message: "Invalid query parameters" });
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    expect(count).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("returns a generic 500 and hides database error details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    findMany.mockRejectedValue(new Error("connect failed postgresql://user:secret@host/db"));

    const { status, body } = await get();

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, message: "Failed to fetch sales" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe("calculations", () => {
  const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

  it.each([
    ["one day before quarter end", "2026-12-30", { year: 2026, quarter: 3 }],
    ["the last day of a quarter", "2026-12-31", { year: 2026, quarter: 4 }],
    ["the first day of a year", "2026-01-01", { year: 2025, quarter: 4 }],
    ["a leap day", "2028-02-29", { year: 2027, quarter: 4 }],
  ])("finds the latest complete quarter for %s", (_name, date, expected) => {
    expect(latestCompleteQuarter(day(date))).toEqual(expected);
  });

  it("crosses year boundaries", () => {
    expect(previousQuarter({ year: 2026, quarter: 1 })).toEqual({ year: 2025, quarter: 4 });
    expect(quarterBounds({ year: 2025, quarter: 4 })).toEqual({
      start: day("2025-10-01"),
      endExclusive: day("2026-01-01"),
    });
  });

  it("rounds percentages and returns null for a zero base", () => {
    expect(percentageChange(21719225, 19112918)).toBe(-12);
    expect(percentageChange(300, 400)).toBe(33.33);
    expect(percentageChange(0, 400)).toBeNull();
    expect(roundToTwo(-0.001)).toBe(0);
  });

  it("derives the status from the change", () => {
    expect([5, -5, 0].map(performanceStatus)).toEqual(["Growth", "Decline", "Stable"]);
  });
});

describe("GET /api/sales/analysis", () => {
  const analysisRow = (overrides: Record<string, unknown> = {}) => ({
    isSummary: true,
    groupId: null,
    groupName: null,
    previousRevenue: 1000n,
    currentRevenue: 800n,
    previousCost: 600n,
    currentCost: 500n,
    previousQuantity: 20n,
    currentQuantity: 15n,
    previousOrders: 10n,
    currentOrders: 8n,
    previousCustomers: 9n,
    currentCustomers: 7n,
    ...overrides,
  });
  const groupRow = (id: string, overrides: Record<string, unknown> = {}) =>
    analysisRow({ isSummary: false, groupId: id, groupName: id, ...overrides });

  async function analyse(query = "") {
    const response = await GET_ANALYSIS(
      new NextRequest(`http://localhost/api/sales/analysis${query}`),
    );
    return { status: response.status, body: await response.json() };
  }
  const sentSql = (): { sql: string; values: unknown[] } => queryRaw.mock.calls[0][0];

  beforeEach(() => {
    aggregate.mockResolvedValue({
      _min: { invoiceDate: new Date("2025-01-01T00:00:00.000Z") },
      _max: { invoiceDate: new Date("2026-12-28T00:00:00.000Z") },
    });
    queryRaw.mockResolvedValue([analysisRow()]);
  });

  it("returns overall analysis for the latest complete quarter by default", async () => {
    const { status, body } = await analyse();

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      message: "Sales analysis fetched successfully",
      data: {
        groupBy: null,
        currentPeriod: {
          year: 2026,
          quarter: 3,
          label: "2026-Q3",
          from: "2026-07-01",
          toExclusive: "2026-10-01",
          isComplete: true,
        },
        previousPeriod: {
          year: 2026,
          quarter: 2,
          label: "2026-Q2",
          from: "2026-04-01",
          toExclusive: "2026-07-01",
          isComplete: true,
        },
        summary: {
          previousRevenue: 1000,
          currentRevenue: 800,
          revenueChange: -200,
          percentageChange: -20,
          previousOrders: 10,
          currentOrders: 8,
          previousCustomers: 9,
          currentCustomers: 7,
          previousQuantity: 20,
          currentQuantity: 15,
          previousGrossProfit: 400,
          currentGrossProfit: 300,
          previousGrossMargin: 40,
          currentGrossMargin: 37.5,
          status: "Decline",
        },
        breakdown: [],
        warnings: [],
      },
    });
    expect(sentSql().sql).not.toContain("GROUPING SETS");
    expect(sentSql().values).toEqual(
      expect.arrayContaining(["Completed", "2026-04-01", "2026-07-01", "2026-10-01"]),
    );
  });

  it.each([
    ["region", "(r.region, r.region)"],
    ["product", "(p.product_id, p.product_name)"],
    ["category", "(p.category, p.category)"],
    ["channel", "(ch.channel, ch.channel)"],
    ["segment", "(c.segment, c.segment)"],
    ["state", "(c.state, c.state)"],
    ["city", "(c.city, c.city)"],
  ])("groups by %s, worst decline first", async (groupBy, columns) => {
    queryRaw.mockResolvedValue([
      groupRow("B", { groupName: "B name", currentRevenue: 1500n }),
      analysisRow({ currentCustomers: 12n }),
      groupRow("A", { currentRevenue: 100n }),
    ]);

    const { body } = await analyse(`?groupBy=${groupBy}`);

    expect(sentSql().sql).toContain(`GROUPING SETS ((), ${columns})`);
    expect(body.data.groupBy).toBe(groupBy);
    expect(body.data.breakdown).toMatchObject([
      { groupId: "A", revenueChange: -900, status: "Decline" },
      { groupId: "B", groupName: "B name", revenueChange: 500, status: "Growth" },
    ]);
    // Taken from the overall row, not 7 + 7 from the groups.
    expect(body.data.summary.currentCustomers).toBe(12);
  });

  it("binds every filter as a parameter", async () => {
    const filters = {
      region: "West' OR 1=1 --",
      state: "Gujarat",
      city: "Surat",
      channel: "Online",
      category: "Home",
      productId: "P001",
      segment: "Retail",
      customerId: "C0001",
    };

    const { status } = await analyse(`?${new URLSearchParams(filters)}`);

    expect(status).toBe(200);
    const { sql, values } = sentSql();
    expect(values).toEqual(expect.arrayContaining(Object.values(filters)));
    for (const value of Object.values(filters)) expect(sql).not.toContain(value);
  });

  it("compares Q1 with Q4 of the previous year", async () => {
    const { body } = await analyse("?year=2026&quarter=1");

    expect(body.data.currentPeriod).toMatchObject({ label: "2026-Q1", from: "2026-01-01" });
    expect(body.data.previousPeriod).toMatchObject({ label: "2025-Q4", from: "2025-10-01" });
    expect(body.data.warnings).toEqual([]);
  });

  it("warns when the requested quarter is incomplete", async () => {
    const { status, body } = await analyse("?year=2026&quarter=4");

    expect(status).toBe(200);
    expect(body.data.currentPeriod.isComplete).toBe(false);
    expect(body.data.warnings).toEqual([expect.stringContaining("2026-Q4 is incomplete")]);
  });

  it("warns when the comparison quarter predates the data", async () => {
    const { body } = await analyse("?year=2025&quarter=1");

    expect(body.data.warnings).toEqual([expect.stringContaining("2024-Q4 is incomplete")]);
  });

  it("handles groups present in only one period", async () => {
    const noPrevious = {
      previousRevenue: null,
      previousCost: null,
      previousQuantity: null,
      previousOrders: 0n,
      previousCustomers: 0n,
    };
    const noCurrent = {
      currentRevenue: null,
      currentCost: null,
      currentQuantity: null,
      currentOrders: 0n,
      currentCustomers: 0n,
    };
    queryRaw.mockResolvedValue([
      analysisRow(),
      groupRow("New", noPrevious),
      groupRow("Gone", noCurrent),
    ]);

    const { body } = await analyse("?groupBy=product");

    expect(body.data.breakdown).toMatchObject([
      { groupId: "Gone", currentRevenue: 0, percentageChange: -100, currentGrossMargin: null },
      {
        groupId: "New",
        previousRevenue: 0,
        previousQuantity: 0,
        revenueChange: 800,
        percentageChange: null,
        previousGrossMargin: null,
        status: "Growth",
      },
    ]);
  });

  it("returns zeros and nulls when nothing matches", async () => {
    queryRaw.mockResolvedValue([]);

    const { status, body } = await analyse("?groupBy=region&region=Nowhere");

    expect(status).toBe(200);
    expect(body.data.breakdown).toEqual([]);
    expect(body.data.summary).toMatchObject({
      previousRevenue: 0,
      currentRevenue: 0,
      percentageChange: null,
      currentGrossMargin: null,
      status: "Stable",
    });
  });

  it("still responds when the database holds no sales", async () => {
    aggregate.mockResolvedValue({ _min: { invoiceDate: null }, _max: { invoiceDate: null } });
    queryRaw.mockResolvedValue([]);

    const { status, body } = await analyse();

    expect(status).toBe(200);
    expect(body.data.warnings).toHaveLength(2);
    expect(body.data.warnings[0]).toContain("No sales data is available");
  });

  it.each([
    ["unknown groupBy", "?groupBy=customer", "groupBy"],
    ["quarter above 4", "?year=2026&quarter=5", "quarter"],
    ["quarter below 1", "?year=2026&quarter=0", "quarter"],
    ["non-numeric quarter", "?year=2026&quarter=Q3", "quarter"],
    ["invalid year", "?year=26&quarter=1", "year"],
    ["quarter without year", "?quarter=3", "year"],
    ["year without quarter", "?year=2026", "quarter"],
    ["unknown parameter", "?from=2026-01-01", "query"],
  ])("returns 400 for %s", async (_name, query, field) => {
    const { status, body } = await analyse(query);

    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, message: "Invalid query parameters" });
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("returns a generic 500 and hides database error details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryRaw.mockRejectedValue(new Error("syntax error at postgresql://user:secret@host/db"));

    const { status, body } = await analyse();

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, message: "Failed to fetch sales analysis" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe("GET /api/sales/top-declines", () => {
  // Only the fields a test cares about; the rest stay at zero.
  const group = (groupId: string, previous: bigint | null, current: bigint | null) => ({
    isSummary: false,
    groupId,
    groupName: `${groupId} name`,
    previousRevenue: previous,
    currentRevenue: current,
    previousCost: null,
    currentCost: null,
    previousQuantity: null,
    currentQuantity: null,
    previousOrders: previous === null ? 0n : 4n,
    currentOrders: current === null ? 0n : 3n,
    previousCustomers: previous === null ? 0n : 2n,
    currentCustomers: current === null ? 0n : 1n,
  });
  const summary = { ...group("", 0n, 0n), isSummary: true, groupId: null, groupName: null };

  async function topDeclines(query = "") {
    const response = await GET_TOP_DECLINES(
      new NextRequest(`http://localhost/api/sales/top-declines${query}`),
    );
    return { status: response.status, body: await response.json() };
  }
  const sentSql = (): { sql: string; values: unknown[] } => queryRaw.mock.calls[0][0];
  const ids = (body: { data: { declines: { groupId: string }[] } }) =>
    body.data.declines.map((decline) => decline.groupId);

  beforeEach(() => {
    aggregate.mockResolvedValue({
      _min: { invoiceDate: new Date("2025-01-01T00:00:00.000Z") },
      _max: { invoiceDate: new Date("2026-12-28T00:00:00.000Z") },
    });
    queryRaw.mockResolvedValue([summary, group("P1", 1000n, 700n), group("P2", 500n, 400n)]);
  });

  it("returns the top 5 declining products of the latest complete quarter by default", async () => {
    const { status, body } = await topDeclines();

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      message: "Top sales declines fetched successfully",
      data: {
        groupBy: "product",
        currentPeriod: {
          year: 2026,
          quarter: 3,
          label: "2026-Q3",
          from: "2026-07-01",
          toExclusive: "2026-10-01",
          isComplete: true,
        },
        previousPeriod: {
          year: 2026,
          quarter: 2,
          label: "2026-Q2",
          from: "2026-04-01",
          toExclusive: "2026-07-01",
          isComplete: true,
        },
        totalDecliningGroups: 2,
        totalDeclineAmount: 400,
        limit: 5,
        declines: [
          {
            rank: 1,
            groupId: "P1",
            groupName: "P1 name",
            previousRevenue: 1000,
            currentRevenue: 700,
            revenueChange: -300,
            declineAmount: 300,
            percentageChange: -30,
            contributionPercentage: 75,
            previousOrders: 4,
            currentOrders: 3,
            previousCustomers: 2,
            currentCustomers: 1,
            status: "Decline",
          },
          {
            rank: 2,
            groupId: "P2",
            groupName: "P2 name",
            previousRevenue: 500,
            currentRevenue: 400,
            revenueChange: -100,
            declineAmount: 100,
            percentageChange: -20,
            contributionPercentage: 25,
            previousOrders: 4,
            currentOrders: 3,
            previousCustomers: 2,
            currentCustomers: 1,
            status: "Decline",
          },
        ],
        warnings: [],
      },
    });
  });

  it.each([
    ["product", "p.product_id, p.product_name"],
    ["category", "p.category, p.category"],
    ["region", "r.region, r.region"],
    ["channel", "ch.channel, ch.channel"],
    ["segment", "c.segment, c.segment"],
    ["state", "c.state, c.state"],
    ["city", "c.city, c.city"],
  ])("supports groupBy=%s with a single aggregate query", async (groupBy, columns) => {
    const { body } = await topDeclines(`?groupBy=${groupBy}`);

    expect(body.data.groupBy).toBe(groupBy);
    expect(sentSql().sql).toContain(`GROUPING SETS ((), (${columns}))`);
    expect(queryRaw).toHaveBeenCalledOnce();
  });

  it("ranks by INR lost rather than by percentage", async () => {
    queryRaw.mockResolvedValue([
      summary,
      group("SmallButSteep", 100n, 10n),
      group("LargeButShallow", 10000n, 9000n),
    ]);

    const { body } = await topDeclines();

    expect(body.data.declines).toMatchObject([
      { rank: 1, groupId: "LargeButShallow", percentageChange: -10 },
      { rank: 2, groupId: "SmallButSteep", percentageChange: -90 },
    ]);
  });

  it("breaks ties by groupId", async () => {
    queryRaw.mockResolvedValue([
      group("C", 300n, 200n),
      group("A", 900n, 800n),
      summary,
      group("B", 200n, 100n),
    ]);

    const { body } = await topDeclines();

    expect(ids(body)).toEqual(["A", "B", "C"]);
  });

  it.each([3, 5])("applies limit %i only after totals are calculated", async (limit) => {
    // Losses of 10, 20 ... 80 add up to 360.
    const groups = Array.from({ length: 8 }, (_, i) =>
      group(`G${i + 1}`, 100n, BigInt(100 - (i + 1) * 10)),
    );
    queryRaw.mockResolvedValue([summary, ...groups]);

    const { body } = await topDeclines(`?limit=${limit}`);

    expect(ids(body)).toEqual(["G8", "G7", "G6", "G5", "G4"].slice(0, limit));
    expect(body.data).toMatchObject({ limit, totalDecliningGroups: 8, totalDeclineAmount: 360 });
    // 80 / 360, a share of every decline and not only those returned.
    expect(body.data.declines[0].contributionPercentage).toBe(22.22);
  });

  it("excludes growing, stable and new groups from the list and totals", async () => {
    queryRaw.mockResolvedValue([
      summary,
      group("Growing", 100n, 900n),
      group("Stable", 100n, 100n),
      group("New", null, 50n),
      group("Declining", 100n, 60n),
    ]);

    const { body } = await topDeclines();

    expect(ids(body)).toEqual(["Declining"]);
    expect(body.data).toMatchObject({ totalDecliningGroups: 1, totalDeclineAmount: 40 });
    expect(body.data.declines[0].contributionPercentage).toBe(100);
  });

  it("includes groups that sold only in the previous period", async () => {
    queryRaw.mockResolvedValue([summary, group("Gone", 250n, null)]);

    const { body } = await topDeclines();

    expect(body.data.declines).toMatchObject([
      {
        groupId: "Gone",
        currentRevenue: 0,
        declineAmount: 250,
        percentageChange: -100,
        currentOrders: 0,
        currentCustomers: 0,
      },
    ]);
  });

  it.each([
    ["nothing matches", []],
    ["every group has a zero base or grew", [summary, group("New", 0n, 5n), group("Zero", 0n, 0n)]],
  ])("returns zero totals when %s", async (_name, rows) => {
    queryRaw.mockResolvedValue(rows);

    const { status, body } = await topDeclines("?region=Nowhere");

    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      totalDecliningGroups: 0,
      totalDeclineAmount: 0,
      declines: [],
    });
  });

  it("filters by region only", async () => {
    await topDeclines("?region=West");

    const { sql, values } = sentSql();
    expect(sql).toContain("r.region = ?");
    expect(values).toContain("West");
    expect(sql).not.toMatch(/(c\.state|c\.city|ch\.channel|p\.category|c\.segment) = \?/);
  });

  it("binds every combined filter as a parameter", async () => {
    const filters = {
      region: "West' OR 1=1 --",
      state: "Gujarat",
      city: "Surat",
      channel: "Online",
      category: "Home",
      productId: "P001",
      segment: "Retail",
      customerId: "C0001",
    };

    await topDeclines(`?${new URLSearchParams(filters)}`);

    const { sql, values } = sentSql();
    expect(values).toEqual(expect.arrayContaining(Object.values(filters)));
    for (const value of Object.values(filters)) expect(sql).not.toContain(value);
  });

  it.each([
    ["a custom quarter", "?year=2025&quarter=3", "2025-Q3", "2025-Q2", []],
    ["Q1 with Q4 of the previous year", "?year=2026&quarter=1", "2026-Q1", "2025-Q4", []],
    ["an incomplete quarter", "?year=2026&quarter=4", "2026-Q4", "2026-Q3", ["2026-Q4 is incomplete"]],
  ])("compares %s", async (_name, query, current, previous, warnings) => {
    const { status, body } = await topDeclines(query);

    expect(status).toBe(200);
    expect(body.data.currentPeriod.label).toBe(current);
    expect(body.data.previousPeriod.label).toBe(previous);
    expect(body.data.warnings).toEqual(warnings.map((text) => expect.stringContaining(text)));
  });

  it.each([
    ["unknown groupBy", "?groupBy=customer", "groupBy"],
    ["empty groupBy", "?groupBy=", "groupBy"],
    ["limit below 1", "?limit=0", "limit"],
    ["limit above 100", "?limit=101", "limit"],
    ["decimal limit", "?limit=2.5", "limit"],
    ["non-numeric limit", "?limit=abc", "limit"],
    ["quarter above 4", "?year=2026&quarter=5", "quarter"],
    ["quarter without year", "?quarter=3", "year"],
    ["year without quarter", "?year=2026", "quarter"],
    ["empty filter", "?region=", "region"],
    ["unknown parameter", "?page=1", "query"],
  ])("returns 400 for %s", async (_name, query, field) => {
    const { status, body } = await topDeclines(query);

    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, message: "Invalid query parameters" });
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("returns a generic 500 and hides database error details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryRaw.mockRejectedValue(new Error("connect failed postgresql://user:secret@host/db"));

    const { status, body } = await topDeclines();

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, message: "Failed to fetch top sales declines" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe("calculateContributions", () => {
  const totals = (overrides: Partial<SalesTotals> = {}): SalesTotals => ({
    revenue: 0,
    quantity: 0,
    listAmount: 0,
    discountAmount: 0,
    returnAmount: 0,
    ...overrides,
  });

  it("calculates all six signed contributions", () => {
    expect(
      calculateContributions(
        500,
        200,
        totals({ quantity: 10, listAmount: 1000, discountAmount: 50, returnAmount: 20 }),
        totals({ quantity: 12, listAmount: 1100, discountAmount: 80, returnAmount: 5 }),
      ),
    ).toEqual({
      "lost-customers": -500,
      "new-customers": 200,
      volume: 200, // 2 extra units at an average of 100
      mix: -100, // list value rose 100, of which volume explains 200
      discounts: -30,
      returns: 15,
    });
  });

  it("weights the list price by quantity and rounds only the final volume impact", () => {
    const previous = totals({ quantity: 3, listAmount: 1000 });
    expect(weightedListPrice(previous)).toBeCloseTo(333.3333, 4);

    const impacts = calculateContributions(
      0,
      0,
      previous,
      totals({ quantity: 303, listAmount: 90000 }),
    );

    // Rounding the price to 333.33 first would give 99999.
    expect(impacts.volume).toBe(100000);
    expect(impacts.mix).toBe(-11000);
  });

  it("stays finite when nothing was ordered before", () => {
    expect(weightedListPrice(totals())).toBeNull();
    expect(
      calculateContributions(0, 0, totals(), totals({ quantity: 5, listAmount: 700 })),
    ).toEqual({
      "lost-customers": 0,
      "new-customers": 0,
      volume: 0,
      mix: 700,
      discounts: 0,
      returns: 0,
    });
  });

  it("orders losses, then gains, then neutral, breaking ties by id", () => {
    const sorted = [
      { id: "zero-b", impactAmount: 0 },
      { id: "gain-small", impactAmount: 5 },
      { id: "loss-b", impactAmount: -10 },
      { id: "zero-a", impactAmount: 0 },
      { id: "gain-big", impactAmount: 90 },
      { id: "loss-a", impactAmount: -10 },
      { id: "loss-big", impactAmount: -50 },
    ].sort(compareImpacts);

    expect(sorted.map(({ id }) => id)).toEqual([
      "loss-big",
      "loss-a",
      "loss-b",
      "gain-big",
      "gain-small",
      "zero-a",
      "zero-b",
    ]);
  });
});

describe("GET /api/root-causes", () => {
  const customerRow = (customerGroup: string, overrides: Record<string, bigint> = {}) => ({
    customerGroup,
    customers: 0n,
    previousRevenue: 0n,
    currentRevenue: 0n,
    previousQuantity: 0n,
    currentQuantity: 0n,
    previousList: 0n,
    currentList: 0n,
    previousDiscount: 0n,
    currentDiscount: 0n,
    previousReturns: 0n,
    currentReturns: 0n,
    ...overrides,
  });
  const lost = customerRow("lost", { customers: 2n, previousRevenue: 500n });
  const added = customerRow("new", { customers: 1n, currentRevenue: 200n });
  const retained = customerRow("retained", {
    customers: 6n,
    previousRevenue: 930n,
    currentRevenue: 1015n,
    previousQuantity: 10n,
    currentQuantity: 12n,
    previousList: 1000n,
    currentList: 1100n,
    previousDiscount: 50n,
    currentDiscount: 80n,
    previousReturns: 20n,
    currentReturns: 5n,
  });

  type Cause = {
    id: string;
    impactAmount: number;
    direction: string;
    confidence: string;
    explanation: string;
    suggestedInvestigation: string;
    evidence: Record<string, number | null>;
  };

  const mockGroups = (...rows: unknown[]) =>
    queryRaw.mockReset().mockResolvedValue(rows);
  async function rootCauses(query = "") {
    const response = await GET_ROOT_CAUSES(
      new NextRequest(`http://localhost/api/root-causes${query}`),
    );
    return { status: response.status, body: await response.json() };
  }
  const cause = (body: { data: { causes: Cause[] } }, id: string): Cause => {
    const found = body.data.causes.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`Missing cause ${id}`);
    return found;
  };
  const sentSql = (): { sql: string; values: unknown[] } => queryRaw.mock.calls[0][0];

  beforeEach(() => {
    aggregate.mockResolvedValue({
      _min: { invoiceDate: new Date("2025-01-01T00:00:00.000Z") },
      _max: { invoiceDate: new Date("2026-12-28T00:00:00.000Z") },
    });
    mockGroups(lost, added, retained);
  });

  it("explains the latest complete quarter by default", async () => {
    const { status, body } = await rootCauses();

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      message: "Root causes fetched successfully",
      data: {
        currentPeriod: { label: "2026-Q3", from: "2026-07-01", toExclusive: "2026-10-01" },
        previousPeriod: { label: "2026-Q2", from: "2026-04-01", toExclusive: "2026-07-01" },
        reconciliation: { explainedChange: -215, unexplainedChange: 0, isReconciled: true },
        warnings: [],
      },
    });
    expect(body.data.summary).toEqual({
      previousRevenue: 1430,
      currentRevenue: 1215,
      revenueChange: -215,
      percentageChange: -15.03,
      previousCustomers: 8,
      currentCustomers: 7,
      lostCustomers: 2,
      newCustomers: 1,
      retainedCustomers: 6,
      churnRate: 25,
    });
    expect(sentSql().values).toEqual(
      expect.arrayContaining(["2026-04-01", "2026-07-01", "2026-10-01"]),
    );
  });

  it("returns all six causes: losses first, then gains, then neutral", async () => {
    mockGroups(lost, added, { ...retained, currentReturns: 20n, currentRevenue: 1000n });

    const { body } = await rootCauses();

    expect(
      body.data.causes.map(({ id, impactAmount, direction }: Cause) => [
        id,
        impactAmount,
        direction,
      ]),
    ).toEqual([
      ["lost-customers", -500, "Negative"],
      ["mix", -100, "Negative"],
      ["discounts", -30, "Negative"],
      ["new-customers", 200, "Positive"],
      ["volume", 200, "Positive"],
      ["returns", 0, "Neutral"],
    ]);
  });

  it("supports every cause with evidence, an explanation and an investigation", async () => {
    const { body } = await rootCauses();

    for (const item of body.data.causes as Cause[]) {
      expect(Object.keys(item).sort()).toEqual([
        "confidence",
        "direction",
        "evidence",
        "explanation",
        "id",
        "impactAmount",
        "suggestedInvestigation",
        "title",
      ]);
      expect(Object.keys(item.evidence).length).toBeGreaterThan(0);
      expect(item.explanation).not.toBe("");
      expect(item.suggestedInvestigation).not.toBe("");
    }
    const lostCause = cause(body, "lost-customers");
    expect(lostCause.evidence).toEqual({
      lostCustomers: 2,
      previousCustomers: 8,
      churnRate: 25,
      lostRevenue: 500,
      shareOfPreviousRevenue: 34.97,
    });
    expect(lostCause.explanation).toContain("2 of 8 customers from 2026-Q2 (25%)");
    expect(lostCause.explanation).toContain("does not show why");
    expect(cause(body, "volume").evidence).toMatchObject({
      quantityChange: 2,
      previousAverageListPrice: 100,
    });
    expect(cause(body, "discounts").evidence).toMatchObject({
      previousDiscountRate: 5,
      currentDiscountRate: 7.27,
    });
  });

  it("builds explanations from the data", async () => {
    mockGroups({ ...lost, customers: 4n, previousRevenue: 123456n }, retained);

    const { body } = await rootCauses();

    expect(cause(body, "lost-customers").explanation).toContain("4 of 10 customers");
    expect(cause(body, "lost-customers").explanation).toContain("INR 1,23,456");
  });

  it("says that lost and new customers may buy outside the selected filters", async () => {
    const overall = await rootCauses();
    mockGroups(lost, added, retained);
    const filtered = await rootCauses("?channel=Online");

    for (const id of ["lost-customers", "new-customers"]) {
      expect(cause(overall.body, id).explanation).not.toContain("selected filters");
      expect(cause(filtered.body, id).explanation).toContain("selected filters");
    }
  });

  describe("confidence", () => {
    const confidences = (body: { data: { causes: Cause[] } }) =>
      Object.fromEntries(body.data.causes.map(({ id, confidence }) => [id, confidence]));
    const allNeedChecking = {
      "lost-customers": "Needs checking",
      "new-customers": "Needs checking",
      volume: "Needs checking",
      mix: "Needs checking",
      discounts: "Needs checking",
      returns: "Needs checking",
    };

    it("confirms direct sums and rates price-based splits as likely", async () => {
      const { body } = await rootCauses();

      expect(confidences(body)).toEqual({
        "lost-customers": "Confirmed",
        "new-customers": "Confirmed",
        volume: "Likely",
        mix: "Likely",
        discounts: "Confirmed",
        returns: "Confirmed",
      });
    });

    it("needs checking when a period is incomplete", async () => {
      const { body } = await rootCauses("?year=2026&quarter=4");

      expect(confidences(body)).toEqual(allNeedChecking);
      expect(body.data.warnings).toEqual([expect.stringContaining("2026-Q4 is incomplete")]);
    });

    it("reports an unexplained amount instead of hiding it", async () => {
      // Net sales are 15 lower than list minus discounts and refunds.
      mockGroups(lost, added, { ...retained, currentRevenue: 1000n });

      const { body } = await rootCauses();

      expect(body.data.reconciliation).toEqual({
        explainedChange: -215,
        unexplainedChange: -15,
        isReconciled: false,
      });
      expect(body.data.warnings).toEqual([expect.stringContaining("-INR 15")]);
      expect(confidences(body)).toEqual({
        ...allNeedChecking,
        "lost-customers": "Confirmed",
        "new-customers": "Confirmed",
      });
    });
  });

  it("handles a slice with no retained customers", async () => {
    mockGroups(lost, added);

    const { body } = await rootCauses();

    expect(body.data.summary).toMatchObject({ retainedCustomers: 0, churnRate: 100 });
    expect(body.data.reconciliation).toMatchObject({ explainedChange: -300, isReconciled: true });
    for (const id of ["volume", "mix", "discounts", "returns"]) {
      expect(cause(body, id)).toMatchObject({
        impactAmount: 0,
        direction: "Neutral",
        confidence: "Needs checking",
        explanation: expect.stringContaining("nothing to compare"),
      });
    }
    expect(cause(body, "volume").evidence.previousAverageListPrice).toBeNull();
    expect(cause(body, "discounts").evidence.previousDiscountRate).toBeNull();
  });

  it("handles no previous sales", async () => {
    mockGroups(added);

    const { body } = await rootCauses();

    expect(body.data.summary).toMatchObject({
      previousRevenue: 0,
      revenueChange: 200,
      percentageChange: null,
      churnRate: null,
    });
    expect(body.data.causes[0]).toMatchObject({ id: "new-customers", impactAmount: 200 });
    expect(body.data.reconciliation.isReconciled).toBe(true);
  });

  it("handles no current sales", async () => {
    mockGroups(lost);

    const { body } = await rootCauses();

    expect(body.data.summary).toMatchObject({
      currentRevenue: 0,
      percentageChange: -100,
      churnRate: 100,
    });
    expect(body.data.causes[0]).toMatchObject({ id: "lost-customers", impactAmount: -500 });
  });

  it("returns six neutral causes when nothing matches", async () => {
    mockGroups();

    const { status, body } = await rootCauses("?region=Nowhere");

    expect(status).toBe(200);
    expect(body.data.causes.map(({ id }: Cause) => id)).toEqual([
      "discounts",
      "lost-customers",
      "mix",
      "new-customers",
      "returns",
      "volume",
    ]);
    for (const item of body.data.causes) {
      expect(item).toMatchObject({
        impactAmount: 0,
        direction: "Neutral",
        confidence: "Needs checking",
      });
    }
    expect(body.data.reconciliation).toEqual({
      explainedChange: 0,
      unexplainedChange: 0,
      isReconciled: true,
    });
    expect(JSON.stringify(body)).not.toMatch(/NaN|Infinity/);
  });

  it("explains revenue growth", async () => {
    mockGroups({ ...added, currentRevenue: 5000n }, retained);

    const { body } = await rootCauses();

    expect(body.data.summary.revenueChange).toBe(5085);
    expect(body.data.reconciliation).toMatchObject({ explainedChange: 5085, isReconciled: true });
  });

  describe("query", () => {
    it("classifies customers after filtering and totals refunds per line before joining", async () => {
      await rootCauses("?region=West");

      const sql = sentSql().sql.replace(/\s+/g, " ");
      const filterAt = sql.indexOf("r.region = ?");
      expect(filterAt).toBeGreaterThan(-1);
      expect(filterAt).toBeLessThan(sql.indexOf("classified AS"));
      expect(sql).toContain(
        "LEFT JOIN ( SELECT order_line_id, SUM(return_amount) AS amount FROM returns GROUP BY order_line_id ) refunds",
      );
      expect(sql).toContain("o.order_status = ?");
      expect(sentSql().values).toContain("Completed");
    });

    it.each([
      ["region", "West", "r.region = ?"],
      ["productId", "P001", "p.product_id = ?"],
    ])("applies the %s filter alone", async (name, value, condition) => {
      await rootCauses(`?${name}=${value}`);

      const { sql, values } = sentSql();
      expect(sql).toContain(condition);
      expect(values).toContain(value);
      // The order status and the filter itself.
      expect(sql.match(/ = \?/g)).toHaveLength(2);
    });

    it("binds every combined filter as a parameter", async () => {
      const filters = {
        region: "West' OR 1=1 --",
        state: "Gujarat",
        city: "Surat",
        channel: "Online",
        category: "Home",
        productId: "P001",
        segment: "Retail",
        customerId: "C0001",
      };

      await rootCauses(`?${new URLSearchParams(filters)}`);

      const { sql, values } = sentSql();
      expect(values).toEqual(expect.arrayContaining(Object.values(filters)));
      for (const value of Object.values(filters)) expect(sql).not.toContain(value);
    });
  });

  it.each([
    ["a custom quarter", "?year=2025&quarter=3", "2025-Q3", "2025-Q2"],
    ["Q1 with Q4 of the previous year", "?year=2026&quarter=1", "2026-Q1", "2025-Q4"],
  ])("compares %s", async (_name, query, current, previous) => {
    const { body } = await rootCauses(query);

    expect(body.data.currentPeriod.label).toBe(current);
    expect(body.data.previousPeriod.label).toBe(previous);
    expect(body.data.warnings).toEqual([]);
  });

  it.each([
    ["quarter above 4", "?year=2026&quarter=5", "quarter"],
    ["quarter without year", "?quarter=3", "year"],
    ["year without quarter", "?year=2026", "quarter"],
    ["empty filter", "?region=", "region"],
    ["groupBy, which is not supported here", "?groupBy=region", "query"],
  ])("returns 400 for %s", async (_name, query, field) => {
    const { status, body } = await rootCauses(query);

    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, message: "Invalid query parameters" });
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("returns a generic 500 and hides database error details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryRaw
      .mockReset()
      .mockRejectedValue(new Error("connect failed postgresql://user:secret@host/db"));

    const { status, body } = await rootCauses();

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, message: "Failed to fetch root causes" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe("GET /api/root-causes/[id]", () => {
  const IDS = ["lost-customers", "new-customers", "volume", "mix", "discounts", "returns"];
  const rows = [
    {
      customerGroup: "lost",
      customers: 2n,
      previousRevenue: 500n,
      currentRevenue: 0n,
      previousQuantity: 4n,
      currentQuantity: 0n,
      previousList: 520n,
      currentList: 0n,
      previousDiscount: 20n,
      currentDiscount: 0n,
      previousReturns: 0n,
      currentReturns: 0n,
    },
    {
      customerGroup: "new",
      customers: 1n,
      previousRevenue: 0n,
      currentRevenue: 200n,
      previousQuantity: 0n,
      currentQuantity: 2n,
      previousList: 0n,
      currentList: 200n,
      previousDiscount: 0n,
      currentDiscount: 0n,
      previousReturns: 0n,
      currentReturns: 0n,
    },
    {
      customerGroup: "retained",
      customers: 6n,
      previousRevenue: 930n,
      currentRevenue: 1015n,
      previousQuantity: 10n,
      currentQuantity: 12n,
      previousList: 1000n,
      currentList: 1100n,
      previousDiscount: 50n,
      currentDiscount: 80n,
      previousReturns: 20n,
      currentReturns: 5n,
    },
  ];

  async function details(id: string, query = "") {
    const response = await GET_ROOT_CAUSE(
      new NextRequest(`http://localhost/api/root-causes/${id}${query}`),
      { params: Promise.resolve({ id }) },
    );
    return { status: response.status, body: await response.json() };
  }
  async function list(query = "") {
    const response = await GET_ROOT_CAUSES(
      new NextRequest(`http://localhost/api/root-causes${query}`),
    );
    return response.json();
  }
  const sentSql = (): { sql: string; values: unknown[] } => queryRaw.mock.calls[0][0];

  beforeEach(() => {
    aggregate.mockResolvedValue({
      _min: { invoiceDate: new Date("2025-01-01T00:00:00.000Z") },
      _max: { invoiceDate: new Date("2026-12-28T00:00:00.000Z") },
    });
    queryRaw.mockResolvedValue(rows);
  });

  it.each([
    [
      "lost-customers",
      -500,
      { previousCustomers: 8, lostCustomers: 2, churnRate: 25, lostRevenue: 500 },
    ],
    ["new-customers", 200, { newCustomers: 1, newRevenue: 200 }],
    [
      "volume",
      200,
      {
        previousQuantity: 10,
        currentQuantity: 12,
        quantityChange: 2,
        previousAverageListPrice: 100,
      },
    ],
    [
      "mix",
      -100,
      { previousAverageListPrice: 100, currentAverageListPrice: 91.67, mixImpact: -100 },
    ],
    [
      "discounts",
      -30,
      {
        previousDiscountAmount: 50,
        currentDiscountAmount: 80,
        previousDiscountRate: 5,
        currentDiscountRate: 7.27,
      },
    ],
    [
      "returns",
      15,
      {
        previousReturnAmount: 20,
        currentReturnAmount: 5,
        previousReturnRate: 2,
        currentReturnRate: 0.45,
      },
    ],
  ])("returns %s with its impact and evidence", async (id, impactAmount, evidence) => {
    const { status, body } = await details(id);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      message: "Root cause details fetched successfully",
      data: { cause: { id, impactAmount, evidence } },
    });
    expect(Object.keys(body.data)).toEqual([
      "currentPeriod",
      "previousPeriod",
      "summary",
      "cause",
      "reconciliation",
      "warnings",
    ]);
  });

  it.each(["", "?region=West", "?year=2026&quarter=4"])(
    "matches the list endpoint for every cause with query '%s'",
    async (query) => {
      const { causes, ...shared } = (await list(query)).data;

      for (const id of IDS) {
        const { body } = await details(id, query);
        const { cause, ...rest } = body.data;
        expect(cause).toEqual(causes.find((item: { id: string }) => item.id === id));
        // Includes reconciliation, which covers all six causes.
        expect(rest).toEqual(shared);
      }
    },
  );

  it.each(["unknown", "Lost-Customers", "lost_customers", "constructor", "__proto__", ""])(
    "returns 404 for id '%s' without querying the database",
    async (id) => {
      const { status, body } = await details(id);

      expect(status).toBe(404);
      expect(body).toEqual({ success: false, message: "Root cause not found" });
      expect(aggregate).not.toHaveBeenCalled();
      expect(queryRaw).not.toHaveBeenCalled();
    },
  );

  it("reports an unknown id before invalid query parameters", async () => {
    expect((await details("unknown", "?quarter=9")).status).toBe(404);
  });

  it("takes the id from the awaited route params, not the URL", async () => {
    const response = await GET_ROOT_CAUSE(
      new NextRequest("http://localhost/api/root-causes/ignored"),
      { params: new Promise((resolve) => setTimeout(() => resolve({ id: "mix" }), 1)) },
    );

    expect((await response.json()).data.cause.id).toBe("mix");
  });

  it.each([
    ["the latest complete quarter by default", "", "2026-Q3", "2026-Q2", []],
    ["a custom quarter", "?year=2025&quarter=3", "2025-Q3", "2025-Q2", []],
    ["Q1 with the previous year", "?year=2026&quarter=1", "2026-Q1", "2025-Q4", []],
    ["an incomplete quarter", "?year=2026&quarter=4", "2026-Q4", "2026-Q3", ["2026-Q4 is incomplete"]],
  ])("compares %s", async (_name, query, current, previous, warnings) => {
    const { body } = await details("discounts", query);

    expect(body.data.currentPeriod.label).toBe(current);
    expect(body.data.previousPeriod.label).toBe(previous);
    expect(body.data.warnings).toEqual(warnings.map((text) => expect.stringContaining(text)));
    expect(body.data.cause.confidence).toBe(warnings.length ? "Needs checking" : "Confirmed");
  });

  it("loads everything with one period lookup and one aggregate query", async () => {
    await details("volume");

    expect(aggregate).toHaveBeenCalledOnce();
    expect(queryRaw).toHaveBeenCalledOnce();
  });

  it.each([
    ["region", { region: "West" }],
    ["product", { productId: "P001" }],
    [
      "every",
      {
        region: "West' OR 1=1 --",
        state: "Gujarat",
        city: "Surat",
        channel: "Online",
        category: "Home",
        productId: "P001",
        segment: "Retail",
        customerId: "C0001",
      },
    ],
  ])("binds the %s filter as a parameter", async (_name, filters) => {
    await details("returns", `?${new URLSearchParams(filters as Record<string, string>)}`);

    const { sql, values } = sentSql();
    expect(values).toEqual(expect.arrayContaining(Object.values(filters)));
    // One more for the order status.
    expect(sql.match(/ = \?/g)).toHaveLength(Object.keys(filters).length + 1);
    expect(sql).not.toContain("1=1");
  });

  it.each(IDS)("returns a neutral %s with no undefined figures when nothing matches", async (id) => {
    queryRaw.mockResolvedValue([]);

    const { status, body } = await details(id, "?region=Nowhere");

    expect(status).toBe(200);
    expect(body.data.cause).toMatchObject({
      id,
      impactAmount: 0,
      direction: "Neutral",
      confidence: "Needs checking",
    });
    expect(body.data.summary).toMatchObject({ percentageChange: null, churnRate: null });
    expect(JSON.stringify(body)).not.toMatch(/NaN|Infinity/);
  });

  it.each([
    ["quarter above 4", "?year=2026&quarter=5", "quarter"],
    ["quarter without year", "?quarter=3", "year"],
    ["empty filter", "?city=", "city"],
    ["unknown parameter", "?limit=5", "query"],
  ])("returns 400 for %s", async (_name, query, field) => {
    const { status, body } = await details("mix", query);

    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, message: "Invalid query parameters" });
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("returns a generic 500 and hides database error details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryRaw.mockRejectedValue(new Error("connect failed postgresql://user:secret@host/db"));

    const { status, body } = await details("mix");

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, message: "Failed to fetch root cause details" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe("repeated query parameters", () => {
  const call = (route: (request: NextRequest) => Promise<Response>, path: string) =>
    async (query: string) => {
      const response = await route(new NextRequest(`http://localhost/api/${path}?${query}`));
      return { status: response.status, body: await response.json() };
    };
  const detail = (id: string) =>
    call(
      (request) => GET_ROOT_CAUSE(request, { params: Promise.resolve({ id }) }),
      `root-causes/${id}`,
    );
  const quarterCases = [
    "region=West&region=East",
    "region=West&region=West",
    "year=2025&year=2026&quarter=1",
    "year=2026&quarter=2&quarter=3",
  ];

  it.each([
    [
      "/api/sales",
      call(GET, "sales"),
      ["region=West&region=East", "region=West&region=West", "limit=5&limit=10", "page=1&page=1"],
    ],
    ["/api/sales/analysis", call(GET_ANALYSIS, "sales/analysis"), quarterCases],
    [
      "/api/sales/top-declines",
      call(GET_TOP_DECLINES, "sales/top-declines"),
      [...quarterCases, "limit=5&limit=10"],
    ],
    ["/api/root-causes", call(GET_ROOT_CAUSES, "root-causes"), quarterCases],
    ["/api/root-causes/[id]", detail("mix"), quarterCases],
  ])("are rejected by %s before any query runs", async (_name, request, queries) => {
    for (const query of queries) {
      const names = [...new URLSearchParams(query).keys()];
      const field = names.find((name, index) => names.indexOf(name) !== index);

      const { status, body } = await request(query);

      expect(status).toBe(400);
      expect(body).toEqual({
        success: false,
        message: "Invalid query parameters",
        errors: [{ field, message: "Must be given only once" }],
      });
    }
    for (const mock of [count, findMany, aggregate, queryRaw]) expect(mock).not.toHaveBeenCalled();
  });

  it("reports each repeated parameter once", async () => {
    const { body } = await call(GET, "sales")("region=A&region=B&region=C&city=X&city=Y");

    expect(body.errors.map(({ field }: { field: string }) => field)).toEqual(["region", "city"]);
  });

  it("still return 404 first for an unknown cause id", async () => {
    expect((await detail("unknown")("region=West&region=East")).status).toBe(404);
  });
});

describe("root cause wording", () => {
  const customerRow = (customerGroup: string, customers: bigint, previous: bigint, current: bigint) => ({
    customerGroup,
    customers,
    previousRevenue: previous,
    currentRevenue: current,
    previousQuantity: previous / 100n,
    currentQuantity: current / 100n,
    previousList: previous,
    currentList: current,
    previousDiscount: 0n,
    currentDiscount: 0n,
    previousReturns: 0n,
    currentReturns: 0n,
  });
  const lost = (customers: bigint) => customerRow("lost", customers, customers * 100n, 0n);
  const added = (customers: bigint) => customerRow("new", customers, 0n, customers * 100n);
  const retained = (customers: bigint) =>
    customerRow("retained", customers, customers * 100n, customers * 100n);

  async function texts(rows: unknown[], query = "") {
    aggregate.mockResolvedValue({
      _min: { invoiceDate: new Date("2025-01-01T00:00:00.000Z") },
      _max: { invoiceDate: new Date("2026-12-28T00:00:00.000Z") },
    });
    queryRaw.mockResolvedValue(rows);
    const response = await GET_ROOT_CAUSES(
      new NextRequest(`http://localhost/api/root-causes${query}`),
    );
    const { causes } = (await response.json()).data as {
      causes: { id: string; explanation: string; suggestedInvestigation: string }[];
    };
    return Object.fromEntries(causes.map((cause) => [cause.id, cause]));
  }

  it.each([
    [
      "none of many",
      [retained(3n)],
      "No customers were lost during this period. All 3 customers from 2026-Q2 purchased again in 2026-Q3.",
      "No lost customers to follow up",
    ],
    [
      "none of one",
      [retained(1n)],
      "No customers were lost during this period. The only customer from 2026-Q2 purchased again in 2026-Q3.",
      "No lost customers to follow up",
    ],
    [
      "one of many",
      [lost(1n), retained(3n)],
      "1 of 4 customers from 2026-Q2 (25%) did not purchase in 2026-Q3. Their 2026-Q2 sales were INR 100. The data does not show why.",
      "Contact this inactive customer",
    ],
    [
      "one of one",
      [lost(1n), added(2n)],
      "1 of 1 customer from 2026-Q2 (100%) did not purchase in 2026-Q3.",
      "Contact this inactive customer",
    ],
    [
      "many",
      [lost(2n), retained(2n)],
      "2 of 4 customers from 2026-Q2 (50%) did not purchase in 2026-Q3.",
      "Contact a sample",
    ],
    [
      "all, with no current sales",
      [lost(2n)],
      "No sales were recorded in 2026-Q3. 2 of 2 customers from 2026-Q2 (100%) did not purchase",
      "Contact a sample",
    ],
    [
      "unmeasurable, with no previous customers",
      [added(2n)],
      "There were no customers in 2026-Q2, so customer loss cannot be measured.",
      "sales in both quarters",
    ],
  ])("describes lost customers: %s", async (_name, rows, explanation, investigation) => {
    const cause = (await texts(rows))["lost-customers"];

    expect(cause.explanation).toContain(explanation);
    expect(cause.suggestedInvestigation).toContain(investigation);
  });

  it.each([
    [
      "none among many",
      [retained(3n)],
      "No new customers were recorded during this period. All 3 customers in 2026-Q3 had also purchased in 2026-Q2.",
      "acquisition activity",
    ],
    [
      "none among one",
      [retained(1n)],
      "The only customer in 2026-Q3 had also purchased in 2026-Q2.",
      "acquisition activity",
    ],
    [
      "one",
      [added(1n), retained(3n)],
      "1 customer purchased in 2026-Q3 but not in 2026-Q2, adding INR 100. This customer may have purchased before 2026-Q2.",
      "Ask this customer",
    ],
    [
      "many",
      [added(2n), retained(3n)],
      "2 customers purchased in 2026-Q3 but not in 2026-Q2, adding INR 200. Some may have purchased before 2026-Q2.",
      "Ask a sample",
    ],
    [
      "no previous customers",
      [added(2n)],
      "There were no customers in 2026-Q2 to compare with, so every customer counts as new.",
      "Ask a sample",
    ],
    [
      "no current sales",
      [lost(2n)],
      "No new customers were recorded during this period. No sales were recorded in 2026-Q3.",
      "why no sales were recorded",
    ],
  ])("describes new customers: %s", async (_name, rows, explanation, investigation) => {
    const cause = (await texts(rows))["new-customers"];

    expect(cause.explanation).toContain(explanation);
    expect(cause.suggestedInvestigation).toContain(investigation);
  });

  it.each([
    ["?region=West", "No sales data is available for the selected filters in 2026-Q2 or 2026-Q3."],
    ["", "No sales data is available in 2026-Q2 or 2026-Q3."],
  ])("says so for every cause when there is no data with query '%s'", async (query, explanation) => {
    const causes = Object.values(await texts([], query));

    expect(causes).toHaveLength(6);
    for (const cause of causes) {
      expect(cause.explanation).toBe(explanation);
      expect(cause.suggestedInvestigation).toContain("sales in both quarters");
    }
  });

  it("makes no retained-customer claims when there are none", async () => {
    const causes = await texts([lost(2n), added(2n)]);

    for (const id of ["volume", "mix", "discounts", "returns"]) {
      expect(causes[id].explanation).toBe(
        "No customers purchased in both periods, so there is nothing to compare.",
      );
      expect(causes[id].suggestedInvestigation).toContain("sales in both quarters");
    }
  });

  it("describes neutral effects without suggesting needless work", async () => {
    const causes = await texts([retained(1n)]);

    expect(causes.volume.explanation).toContain("the one retained customer stayed at 1 ");
    expect(causes.volume.explanation).toContain("no change in value");
    expect(causes.mix.explanation).toContain("list value did not change");
    expect(causes.discounts.explanation).toBe(
      "No discounts were given to the one retained customer in 2026-Q2 or 2026-Q3.",
    );
    expect(causes.returns.explanation).toBe(
      "No refunds were recorded on the one retained customer's orders from 2026-Q2 or 2026-Q3.",
    );
    for (const id of ["volume", "mix", "discounts", "returns"]) {
      expect(causes[id].suggestedInvestigation).toMatch(/^No .* effect to investigate/);
    }
  });

  it.each([
    ["channel=Online", true],
    ["category=Home", true],
    ["productId=P001", true],
    // Fixed per customer, so these cannot hide purchases made elsewhere.
    ["region=West", false],
    ["state=Gujarat", false],
    ["city=Surat", false],
    ["segment=Retail", false],
    ["customerId=C0001", false],
  ])("mentions purchases outside the filter only when possible: %s", async (query, mentions) => {
    const causes = await texts([lost(2n), added(2n), retained(2n)], `?${query}`);

    expect(causes["lost-customers"].explanation.includes("elsewhere in the business")).toBe(mentions);
    expect(causes["new-customers"].explanation.includes("outside the selected filters")).toBe(mentions);
  });
});
