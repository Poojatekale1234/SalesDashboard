import { z } from "zod";
import { ROOT_CAUSE_IDS } from "../lib/calculations";
import type { FieldError } from "../types/sales";

// Keeps the row offset well inside the 32-bit range.
const MAX_PAGE = 1_000_000;
const MAX_LIMIT = 100;

const integerParam = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+$/, "Must be a whole number")
    .transform(Number)
    .pipe(
      z
        .number()
        .min(min, `Must be at least ${min}`)
        .max(max, `Must be at most ${max}`),
    );

const textParam = z
  .string()
  .trim()
  .min(1, "Must not be empty")
  .max(100, "Must be at most 100 characters")
  // PostgreSQL text cannot hold NUL, so reject control characters up front.
  .regex(/^\P{Cc}*$/u, "Contains invalid characters");

const dateParam = z.iso
  .date("Must be a valid date in YYYY-MM-DD format")
  // PostgreSQL has no year 0.
  .refine((value) => !value.startsWith("0000"), "Must be a valid date in YYYY-MM-DD format");

const dimensionFilters = {
  region: textParam.optional(),
  state: textParam.optional(),
  city: textParam.optional(),
  channel: textParam.optional(),
  category: textParam.optional(),
  productId: textParam.optional(),
  segment: textParam.optional(),
  customerId: textParam.optional(),
};

// Strict: a misspelled filter must fail rather than return unfiltered data.
export const salesListQuerySchema = z
  .strictObject({
    page: integerParam(1, MAX_PAGE).default(1),
    limit: integerParam(1, MAX_LIMIT).default(10),
    ...dimensionFilters,
    orderStatus: textParam.optional(),
    from: dateParam.optional(),
    toExclusive: dateParam.optional(),
    sortBy: z.enum(["orderDate", "netSales", "quantity"]).default("orderDate"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  // ISO dates sort correctly as plain strings.
  .refine((q) => !q.from || !q.toExclusive || q.from < q.toExclusive, {
    path: ["from"],
    message: "from must be earlier than toExclusive",
  });

export type SalesListQuery = z.output<typeof salesListQuerySchema>;

const groupByParam = z.enum([
  "region",
  "product",
  "category",
  "channel",
  "segment",
  "state",
  "city",
]);

const quarterFields = {
  year: integerParam(2000, 2100).optional(),
  quarter: integerParam(1, 4).optional(),
};

function requireYearWithQuarter(
  { year, quarter }: { year?: number; quarter?: number },
  ctx: z.RefinementCtx,
) {
  if (quarter !== undefined && year === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["year"],
      message: "year is required when quarter is given",
    });
  }
  if (year !== undefined && quarter === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["quarter"],
      message: "quarter is required when year is given",
    });
  }
}

export const salesAnalysisQuerySchema = z
  .strictObject({
    groupBy: groupByParam.optional(),
    ...quarterFields,
    ...dimensionFilters,
  })
  .superRefine(requireYearWithQuarter);

export type SalesAnalysisQuery = z.output<typeof salesAnalysisQuerySchema>;

export const topDeclinesQuerySchema = z
  .strictObject({
    groupBy: groupByParam.default("product"),
    limit: integerParam(1, MAX_LIMIT).default(5),
    ...quarterFields,
    ...dimensionFilters,
  })
  .superRefine(requireYearWithQuarter);

export type TopDeclinesQuery = z.output<typeof topDeclinesQuerySchema>;

export const rootCauseIdSchema = z.enum(ROOT_CAUSE_IDS);

export const rootCausesQuerySchema = z
  .strictObject({ ...quarterFields, ...dimensionFilters })
  .superRefine(requireYearWithQuarter);

export type RootCausesQuery = z.output<typeof rootCausesQuerySchema>;

const toFieldErrors = (error: z.ZodError): FieldError[] =>
  error.issues.map((issue) => ({
    field: issue.path.join(".") || "query",
    message: issue.message,
  }));

/** Validates a URL's query string. Each parameter may be given only once. */
export function parseQuery<Schema extends z.ZodType>(
  schema: Schema,
  url: string,
): { success: true; data: z.output<Schema> } | { success: false; errors: FieldError[] } {
  const { searchParams } = new URL(url);
  // Checked first, because a plain object would silently keep only the last value.
  const repeated = [...new Set(searchParams.keys())].filter(
    (name) => searchParams.getAll(name).length > 1,
  );
  if (repeated.length > 0) {
    return {
      success: false,
      errors: repeated.map((field) => ({ field, message: "Must be given only once" })),
    };
  }

  const parsed = schema.safeParse(Object.fromEntries(searchParams));
  return parsed.success
    ? { success: true, data: parsed.data }
    : { success: false, errors: toFieldErrors(parsed.error) };
}
