CREATE SCHEMA retail_v2;
SET search_path TO retail_v2;
CREATE TABLE sales_upload (
  order_line_id text,
  order_id text,
  order_date date,
  invoice_date date,
  order_status text,
  customer_id text,
  segment text,
  region_id text,
  region text,
  state text,
  city text,
  channel_id text,
  channel text,
  store_id text,
  salesperson_id text,
  payment_method text,
  payment_status text,
  product_id text,
  product_name text,
  category text,
  product_tier text,
  unit_price integer,
  unit_cost integer,
  quantity integer,
  list_amount integer,
  promotion_id text,
  discount_reason text,
  discount_amount integer,
  return_id text,
  return_date date,
  return_reason text,
  returned_quantity integer,
  return_amount integer,
  cost_amount integer,
  net_sales integer,
  PRIMARY KEY (order_line_id));
CREATE TABLE daily_targets (
  sales_date date,
  region_id text,
  target_inr integer,
  PRIMARY KEY (sales_date,region_id));
CREATE TABLE actions (
  action_id text,
  period text,
  cause text,
  confidence text,
  evidence_or_test text,
  action text,
  owner text,
  expected_recovery_inr integer,
  due_date date,
  status text,
  PRIMARY KEY (action_id));
ALTER TABLE sales_upload ADD CHECK (quantity > 0 AND unit_price > 0 AND list_amount = quantity*unit_price AND net_sales=CASE WHEN order_status='Cancelled' THEN 0 ELSE list_amount-discount_amount-return_amount END);
CREATE INDEX sales_filter ON sales_upload(invoice_date,region_id,channel_id);
CREATE VIEW daily_region AS
WITH actual AS (
 SELECT invoice_date, region_id, SUM(net_sales) AS revenue
 FROM sales_upload WHERE order_status='Completed' GROUP BY invoice_date,region_id
)
SELECT t.sales_date,t.region_id,t.target_inr,COALESCE(a.revenue,0) AS revenue
FROM daily_targets t LEFT JOIN actual a ON a.invoice_date=t.sales_date AND a.region_id=t.region_id;