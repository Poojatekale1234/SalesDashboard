import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { prisma } from "../src/lib/prisma";

type Row = Record<string, string>;

function readCsv(file: string): Row[] {
  const text = readFileSync(path.join(process.cwd(), "data", file), "utf8");
  const { data, errors } = Papa.parse<Row>(text, { header: true, skipEmptyLines: true });
  if (errors.length) throw new Error(`${file}: ${errors[0].message} (row ${errors[0].row})`);
  return data;
}

function int(value: string): number {
  const n = Number(value);
  if (value === "" || !Number.isInteger(n)) throw new Error(`Invalid integer: "${value}"`);
  return n;
}

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

async function main() {
  // Never mix a seed with existing data.
  if ((await prisma.region.count()) > 0) {
    console.log("Database already has data. Nothing was changed.");
    return;
  }

  const regions = readCsv("tables/regions.csv").map((r) => ({ regionId: r.region_id, region: r.region }));
  const channels = readCsv("tables/channels.csv").map((r) => ({ channelId: r.channel_id, channel: r.channel }));
  const products = readCsv("tables/products.csv").map((r) => ({
    productId: r.product_id,
    productName: r.product_name,
    category: r.category,
    productTier: r.product_tier,
    unitPrice: int(r.unit_price),
    unitCost: int(r.unit_cost),
  }));
  const promotions = readCsv("tables/promotions.csv").map((r) => ({
    promotionId: r.promotion_id,
    discountReason: r.discount_reason,
  }));
  const customers = readCsv("tables/customers.csv").map((r) => ({
    customerId: r.customer_id,
    segment: r.segment,
    regionId: r.region_id,
    state: r.state,
    city: r.city,
  }));
  const orders = readCsv("tables/orders.csv").map((r) => ({
    orderId: r.order_id,
    orderDate: date(r.order_date),
    invoiceDate: r.invoice_date ? date(r.invoice_date) : null,
    orderStatus: r.order_status,
    customerId: r.customer_id,
    channelId: r.channel_id,
    storeId: r.store_id,
    salespersonId: r.salesperson_id,
    paymentMethod: r.payment_method,
  }));
  const orderLines = readCsv("tables/order_lines.csv").map((r) => ({
    orderLineId: r.order_line_id,
    orderId: r.order_id,
    productId: r.product_id,
    quantity: int(r.quantity),
    promotionId: r.promotion_id || null,
    listAmount: int(r.list_amount),
    discountAmount: int(r.discount_amount),
    paymentStatus: r.payment_status,
    costAmount: int(r.cost_amount),
    netSales: int(r.net_sales),
  }));
  const returns = readCsv("tables/returns.csv").map((r) => ({
    returnId: r.return_id,
    orderLineId: r.order_line_id,
    returnDate: date(r.return_date),
    returnReason: r.return_reason,
    returnedQuantity: int(r.returned_quantity),
    returnAmount: int(r.return_amount),
  }));
  const dailyTargets = readCsv("seed/daily_targets.csv").map((r) => ({
    salesDate: date(r.sales_date),
    regionId: r.region_id,
    targetInr: int(r.target_inr),
  }));
  const actions = readCsv("seed/actions.csv").map((r) => ({
    actionId: r.action_id,
    period: r.period,
    cause: r.cause,
    confidence: r.confidence,
    evidenceOrTest: r.evidence_or_test,
    action: r.action,
    owner: r.owner,
    expectedRecoveryInr: int(r.expected_recovery_inr),
    dueDate: date(r.due_date),
    status: r.status,
  }));

  // All or nothing: a failure leaves the database empty.
  await prisma.$transaction(
    async (tx) => {
      await tx.region.createMany({ data: regions });
      await tx.channel.createMany({ data: channels });
      await tx.product.createMany({ data: products });
      await tx.promotion.createMany({ data: promotions });
      await tx.customer.createMany({ data: customers });
      await tx.order.createMany({ data: orders });
      await tx.orderLine.createMany({ data: orderLines });
      await tx.orderReturn.createMany({ data: returns });
      await tx.dailyTarget.createMany({ data: dailyTargets });
      await tx.action.createMany({ data: actions });
    },
    { timeout: 120_000 },
  );

  console.log(`Loaded ${orders.length} orders and ${orderLines.length} order lines.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
