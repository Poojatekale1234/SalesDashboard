SELECT SUM(net_sales) AS revenue, COUNT(DISTINCT order_id) AS orders,
COUNT(DISTINCT customer_id) AS customers,
100.0 * SUM(net_sales-cost_amount) / NULLIF(SUM(net_sales),0) AS margin_pct
FROM retail_v2.sales_upload
WHERE order_status='Completed' AND invoice_date >= $1 AND invoice_date < $2
AND ($3::text IS NULL OR region=$3) AND ($4::text IS NULL OR channel=$4)
AND ($5::text IS NULL OR product_id=$5) AND ($6::text IS NULL OR segment=$6)
AND ($7::text IS NULL OR category=$7);