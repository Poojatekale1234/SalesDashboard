TECH TITANS | Sales decline V2 | Synthetic retail | INR excluding GST
All people, transactions, discounts and scenarios are simulated. V2 replaces V1.
2025-01-01 to 2026-12-28. Calendar quarters. Q4 2026 is partial.

START HERE
1. React upload: select sales_v2.csv ONLY (UTF-8, header, comma). The proposed
   POST /api/upload accepts multipart field file. No ZIP parser is needed.
2. A developer loads seed/daily_targets.csv and seed/actions.csv once in PostgreSQL.
   Targets are by date + region. Actions are editable examples, not sales lines.
3. Optional shortcut: in a fresh demo database, from the extracted folder run
   psql -U postgres -d your_database -f demo_load.psql
   This already loads all three files. Skip the UI import in that case.
   For UI-first setup run schema.sql once then only the two seed copy commands
   from demo_load.psql in psql. Do not reload seeds on sales refresh.
4. tables/ is an optional normalized alternative, NOT additional transactions.
   checks/ is for QA only. INVALID_test_only.csv deliberately contains bad data.

API CONTRACT (suggested, not a running server)
Use Express multipart middleware, a CSV parser and pg. Allow e.g. 15 MB.
Validate column names, dates, IDs, FK consistency, nonnegative values, quantity,
line math and unique order_line_id before committing. Treat blanks as NULL.
Use a transaction and temporary staging table. For this full snapshot replace
sales rows only after validation, keeping last good data on failure. Do not
append repeats or erase actions. Record last successful refresh and coverage.
GET /api/dashboard?from=2026-07-01&toExclusive=2026-10-01&region=West&channel=Online
Use filter.sql with pg values [from,toExclusive,region,channel,productId,segment,category].
Pass null for omitted filters. For this example expect INR 2993601, 365 orders,
305 customers. Use the same filters for all charts and both comparison periods.
Apply filters before comparing customer sets. Segment-level lost means absent
from that slice, not necessarily lost to the whole company.
Daily targets have no product/channel breakdown. Show region-only targets or
disable target comparison for unsupported filters. Actions are company-wide.

DATA GUIDE
One row = one order line. 25,000 lines / 15,104 distinct orders. 836 cancelled
lines. Count distinct order_id. Exclude Cancelled from all sales and churn.
Orders can have multiple lines. Payment status is per line. Completed means
invoiced. This demo uses invoice day = order day. Partial refunds are attributed
back to invoice day. Return date is available for operational analysis.
list_amount = unit_price * quantity. net_sales = list_amount - discount_amount
- return_amount for completed lines. Cancelled net_sales and cost_amount = 0.
Cost = unit_cost * (quantity - returned_quantity). Margin % = 100 * sum(net_sales
- cost_amount) / sum(net_sales). Do not subtract refunds twice.
Customer geography is fixed. Channel is per order. Product tier and price are
fixed by product. No promo or return means blank IDs and zero related amounts.
Normalized joins: order_lines -> orders using order_id -> customers using
customer_id -> regions using region_id. orders -> channels using channel_id.
order_lines -> products using product_id. LEFT JOIN promotions using promotion_id
and returns using order_line_id. Max one refund per line here.

CHECKS
2026 Q2 21719225 vs Q3 19112918. Decline 2606307 (12% by design).
260 lost / 1850 active Q2. 150 new. Lost -3150706, new +1550475.
Only for retained customers: volume +105057, mix -603457, discounts -336666,
returns -171010. Volume = change in ordered units * prior weighted list price,
rounded to rupees. Mix = list amount change minus volume. List price effect 0.
These are accounting contributions, not proof of customer motivation.
See checks/quarter_checks.csv. Actions are illustrative, not extra contributions.
Pulse demo 2026-12-29: Dec 28 actual 144493 vs target 142400. Aggregate sales by
invoice date and region BEFORE joining targets. daily_region view does this.
If a refresh fails, show a stale-data warning instead of treating it as zero.
