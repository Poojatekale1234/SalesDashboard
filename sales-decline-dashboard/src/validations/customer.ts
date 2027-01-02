import { z } from "zod";
import { rootCausesQuerySchema, salesListQuerySchema } from "./sales";

// Shared with the sales APIs, so every module accepts the same values.
const { page, limit, region, state, city, channel, category, productId, segment, customerId } =
  salesListQuerySchema.shape;

export const customerListQuerySchema = z.strictObject({
  page,
  limit,
  region,
  state,
  city,
  channel,
  category,
  productId,
  segment,
  customerId,
});

export type CustomerListQuery = z.output<typeof customerListQuerySchema>;

/** A quarter plus filters, exactly as the root cause API accepts them. */
export const churnQuerySchema = rootCausesQuerySchema;

export type ChurnQuery = z.output<typeof churnQuerySchema>;

export const customerGroupQuerySchema = churnQuerySchema.safeExtend({ page, limit });

export type CustomerGroupQuery = z.output<typeof customerGroupQuerySchema>;

export const customerIdSchema = customerId.unwrap();

export const customerOrdersQuerySchema = z.strictObject({ page, limit });

export type CustomerOrdersQuery = z.output<typeof customerOrdersQuerySchema>;
