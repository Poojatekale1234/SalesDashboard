/**
 * Read-only integration tests for the sales and root cause APIs.
 *
 * Precondition: DATABASE_URL (from .env) points to a PostgreSQL database holding
 * the unmodified V2 dataset, as loaded into an empty database by `npm run db:seed`.
 * Expected values are read from data/, never written here.
 *
 * Skipped unless RUN_DB_TESTS=1. In Windows CMD:
 *   set RUN_DB_TESTS=1&& npx vitest run tests/sales.integration.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { NextRequest } from "next/server";
import Papa from "papaparse";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RootCause, RootCauseAnalysis, SalesAnalysis, SalesList } from "../src/types/sales";

// Trimmed because CMD keeps the space in `set RUN_DB_TESTS=1 && ...`.
const enabled = process.env.RUN_DB_TESTS?.trim() === "1";

type Row = Record<string, string>;

const readCsv = (file: string): Row[] =>
  Papa.parse<Row>(readFileSync(path.join(process.cwd(), "data", file), "utf8"), {
    header: true,
    skipEmptyLines: true,
  }).data;

const QA_ROWS = readCsv("checks/quarter_checks.csv");
// quarter_checks.csv compares these two quarters.
const QA_PERIOD = "year=2026&quarter=3";

/** Turns "region=West" or "product_id=P001" into a query string; "All" has no filter. */
const qaQuery = (filter: string) =>
  filter === "All" ? QA_PERIOD : `${QA_PERIOD}&${filter.replace("product_id=", "productId=")}`;

describe.runIf(enabled)("sales APIs against PostgreSQL", { timeout: 30_000 }, () => {
  let prisma: typeof import("../src/lib/prisma").prisma;
  let salesRows: Row[];
  let get: <T>(url: string) => Promise<T>;

  beforeAll(async () => {
    config({ quiet: true });
    if (!process.env.DATABASE_URL) {
      throw new Error("RUN_DB_TESTS=1 needs DATABASE_URL. Set it in .env.");
    }
    // PostgreSQL itself rejects any write made through these connections.
    process.env.PGOPTIONS = "-c default_transaction_read_only=on";

    // Imported here because the client reads DATABASE_URL when it loads.
    ({ prisma } = await import("../src/lib/prisma"));
    const routes = {
      sales: (await import("../src/app/api/sales/route")).GET,
      "sales/analysis": (await import("../src/app/api/sales/analysis/route")).GET,
      "sales/top-declines": (await import("../src/app/api/sales/top-declines/route")).GET,
      "root-causes": (await import("../src/app/api/root-causes/route")).GET,
    };
    const rootCauseRoute = (await import("../src/app/api/root-causes/[id]/route")).GET;

    get = async <T>(url: string): Promise<T> => {
      const request = new NextRequest(`http://localhost/api/${url}`);
      const route = url.split("?")[0];
      const response =
        route in routes
          ? await routes[route as keyof typeof routes](request)
          : await rootCauseRoute(request, {
              params: Promise.resolve({ id: route.replace("root-causes/", "") }),
            });
      const body = await response.json();
      if (response.status !== 200) throw new Error(`${url} returned ${response.status}`);
      return body.data as T;
    };

    let lineCount: number;
    try {
      lineCount = await prisma.orderLine.count();
    } catch {
      // The original error is dropped because it can contain connection details.
      throw new Error(
        "Cannot read the test database. Check that PostgreSQL is running, migrations are applied and DATABASE_URL in .env is correct.",
      );
    }
    salesRows = readCsv("sales_v2.csv");
    if (lineCount !== salesRows.length) {
      throw new Error(
        `These tests need the unmodified V2 dataset: expected ${salesRows.length} order lines but found ${lineCount}.`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("runs in a read-only session", async () => {
    const [row] = await prisma.$queryRaw<{ default_transaction_read_only: string }[]>`
      SHOW default_transaction_read_only`;
    expect(row.default_transaction_read_only).toBe("on");
  });

  describe("quarter_checks.csv", () => {
    it.each(QA_ROWS.map((row) => [row.filter, row] as const))("matches %s", async (filter, row) => {
      const query = qaQuery(filter);
      const rootCauses = await get<RootCauseAnalysis>(`root-causes?${query}`);
      const { summary, reconciliation } = rootCauses;
      const impacts = Object.fromEntries(
        rootCauses.causes.map(({ id, impactAmount }) => [id, impactAmount]),
      );

      expect({
        previous: summary.previousRevenue,
        current: summary.currentRevenue,
        prior_customers: summary.previousCustomers,
        lost_count: summary.lostCustomers,
        new_count: summary.newCustomers,
        lost: impacts["lost-customers"],
        new: impacts["new-customers"],
        volume: impacts.volume,
        mix: impacts.mix,
        discount: impacts.discounts,
        returns: impacts.returns,
      }).toEqual(
        Object.fromEntries(
          Object.entries(row)
            .filter(([column]) => column !== "filter")
            .map(([column, value]) => [column, Number(value)]),
        ),
      );
      expect(reconciliation).toEqual({
        explainedChange: Number(row.current) - Number(row.previous),
        unexplainedChange: 0,
        isReconciled: true,
      });

      const analysis = await get<SalesAnalysis>(`sales/analysis?${query}`);
      expect(analysis.summary).toMatchObject({
        previousRevenue: summary.previousRevenue,
        currentRevenue: summary.currentRevenue,
        revenueChange: summary.revenueChange,
        percentageChange: summary.percentageChange,
        previousCustomers: summary.previousCustomers,
        currentCustomers: summary.currentCustomers,
      });
    });

    it("holds the full set of rows", () => {
      expect(QA_ROWS).toHaveLength(115);
    });
  });

  it("ranks declining regions as the QA figures do", async () => {
    const expected = QA_ROWS.filter((row) => row.filter.startsWith("region="))
      .map((row) => ({
        groupId: row.filter.replace("region=", ""),
        declineAmount: Number(row.previous) - Number(row.current),
      }))
      .filter((row) => row.declineAmount > 0)
      .sort((a, b) => b.declineAmount - a.declineAmount);

    const { declines } = await get<{ declines: { groupId: string; declineAmount: number }[] }>(
      `sales/top-declines?groupBy=region&${QA_PERIOD}`,
    );

    expect(
      declines.map(({ groupId, declineAmount }) => ({ groupId, declineAmount })),
    ).toEqual(expected);
  });

  it.each(["", "region=West", "productId=P001", "channel=Online&segment=Retail", "region=Nowhere"])(
    "returns the same cause from the list and detail endpoints with filter '%s'",
    async (filter) => {
      const query = [QA_PERIOD, filter].filter(Boolean).join("&");
      const { causes, ...shared } = await get<RootCauseAnalysis>(`root-causes?${query}`);

      expect(causes).toHaveLength(6);
      for (const cause of causes) {
        const detail = await get<{ cause: RootCause }>(`root-causes/${cause.id}?${query}`);
        expect(detail).toEqual({ ...shared, cause });
      }
    },
  );

  describe("sales list", () => {
    it.each<[string, (row: Row) => boolean]>([
      ["", () => true],
      ["region=West", (row) => row.region === "West"],
      ["orderStatus=Cancelled", (row) => row.order_status === "Cancelled"],
      ["productId=P001", (row) => row.product_id === "P001"],
      [
        "from=2026-07-01&toExclusive=2026-10-01",
        (row) => row.order_date >= "2026-07-01" && row.order_date < "2026-10-01",
      ],
      [
        "channel=Online&category=Home&segment=Retail&region=West",
        (row) =>
          row.channel === "Online" &&
          row.category === "Home" &&
          row.segment === "Retail" &&
          row.region === "West",
      ],
      ["region=Nowhere", () => false],
    ])("matches the source file with filter '%s'", async (filter, matches) => {
      const expected = salesRows
        .filter(matches)
        .sort((a, b) =>
          a.order_date === b.order_date
            ? a.order_line_id < b.order_line_id
              ? -1
              : 1
            : a.order_date < b.order_date
              ? 1
              : -1,
        );

      const { sales, pagination } = await get<SalesList>(`sales?limit=50&page=1&${filter}`);

      expect(pagination.totalRecords).toBe(expected.length);
      expect(
        sales.map(({ orderLineId, netSales, customerId }) => [orderLineId, netSales, customerId]),
      ).toEqual(
        expected
          .slice(0, 50)
          .map((row) => [row.order_line_id, Number(row.net_sales), row.customer_id]),
      );
    });
  });
});
