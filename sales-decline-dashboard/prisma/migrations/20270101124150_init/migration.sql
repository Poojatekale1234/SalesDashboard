-- CreateTable
CREATE TABLE "regions" (
    "region_id" TEXT NOT NULL,
    "region" TEXT NOT NULL,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("region_id")
);

-- CreateTable
CREATE TABLE "channels" (
    "channel_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,

    CONSTRAINT "channels_pkey" PRIMARY KEY ("channel_id")
);

-- CreateTable
CREATE TABLE "products" (
    "product_id" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "product_tier" TEXT NOT NULL,
    "unit_price" INTEGER NOT NULL,
    "unit_cost" INTEGER NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "promotion_id" TEXT NOT NULL,
    "discount_reason" TEXT NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("promotion_id")
);

-- CreateTable
CREATE TABLE "customers" (
    "customer_id" TEXT NOT NULL,
    "segment" TEXT NOT NULL,
    "region_id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "city" TEXT NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "orders" (
    "order_id" TEXT NOT NULL,
    "order_date" DATE NOT NULL,
    "invoice_date" DATE,
    "order_status" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "salesperson_id" TEXT NOT NULL,
    "payment_method" TEXT NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_lines" (
    "order_line_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "promotion_id" TEXT,
    "list_amount" INTEGER NOT NULL,
    "discount_amount" INTEGER NOT NULL,
    "payment_status" TEXT NOT NULL,
    "cost_amount" INTEGER NOT NULL,
    "net_sales" INTEGER NOT NULL,

    CONSTRAINT "order_lines_pkey" PRIMARY KEY ("order_line_id")
);

-- CreateTable
CREATE TABLE "returns" (
    "return_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "return_date" DATE NOT NULL,
    "return_reason" TEXT NOT NULL,
    "returned_quantity" INTEGER NOT NULL,
    "return_amount" INTEGER NOT NULL,

    CONSTRAINT "returns_pkey" PRIMARY KEY ("return_id")
);

-- CreateTable
CREATE TABLE "daily_targets" (
    "sales_date" DATE NOT NULL,
    "region_id" TEXT NOT NULL,
    "target_inr" INTEGER NOT NULL,

    CONSTRAINT "daily_targets_pkey" PRIMARY KEY ("sales_date","region_id")
);

-- CreateTable
CREATE TABLE "actions" (
    "action_id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "evidence_or_test" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "expected_recovery_inr" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "actions_pkey" PRIMARY KEY ("action_id")
);

-- CreateIndex
CREATE INDEX "customers_region_id_idx" ON "customers"("region_id");

-- CreateIndex
CREATE INDEX "orders_customer_id_idx" ON "orders"("customer_id");

-- CreateIndex
CREATE INDEX "orders_channel_id_idx" ON "orders"("channel_id");

-- CreateIndex
CREATE INDEX "orders_invoice_date_idx" ON "orders"("invoice_date");

-- CreateIndex
CREATE INDEX "order_lines_order_id_idx" ON "order_lines"("order_id");

-- CreateIndex
CREATE INDEX "order_lines_product_id_idx" ON "order_lines"("product_id");

-- CreateIndex
CREATE INDEX "order_lines_promotion_id_idx" ON "order_lines"("promotion_id");

-- CreateIndex
CREATE INDEX "returns_order_line_id_idx" ON "returns"("order_line_id");

-- CreateIndex
CREATE INDEX "daily_targets_region_id_idx" ON "daily_targets"("region_id");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("region_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("channel_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("product_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("promotion_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "returns" ADD CONSTRAINT "returns_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("order_line_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_targets" ADD CONSTRAINT "daily_targets_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("region_id") ON DELETE RESTRICT ON UPDATE CASCADE;
