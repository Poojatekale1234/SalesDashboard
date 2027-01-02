import type { ImpactDirection, PerformanceStatus, RootCauseId } from "../lib/calculations";

/** One order line, flattened for the transaction listing. Amounts are in INR. */
export interface SalesRecord {
  orderLineId: string;
  orderId: string;
  /** YYYY-MM-DD */
  orderDate: string;
  /** YYYY-MM-DD, or null when the order was never invoiced. */
  invoiceDate: string | null;
  orderStatus: string;
  customerId: string;
  region: string;
  state: string;
  city: string;
  segment: string;
  channel: string;
  productId: string;
  productName: string;
  category: string;
  productTier: string;
  quantity: number;
  unitPrice: number;
  listAmount: number;
  discountAmount: number;
  /** Already net of discounts and refunds. */
  netSales: number;
  paymentStatus: string;
}

export interface SalesPagination {
  currentPage: number;
  limit: number;
  totalRecords: number;
  totalPages: number;
}

export interface SalesList {
  sales: SalesRecord[];
  pagination: SalesPagination;
}

export interface SalesSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface SalesErrorResponse {
  success: false;
  message: string;
  errors?: FieldError[];
}

export type SalesGroupBy =
  | "region"
  | "product"
  | "category"
  | "channel"
  | "segment"
  | "state"
  | "city";

export interface SalesPeriod {
  year: number;
  quarter: number;
  /** For example "2026-Q3" */
  label: string;
  /** YYYY-MM-DD, inclusive */
  from: string;
  /** YYYY-MM-DD, exclusive */
  toExclusive: string;
  /** False when the dataset does not cover the whole quarter. */
  isComplete: boolean;
}

/** Amounts are in INR. Percentages are null when their denominator is zero. */
export interface SalesMetrics {
  previousRevenue: number;
  currentRevenue: number;
  revenueChange: number;
  percentageChange: number | null;
  previousOrders: number;
  currentOrders: number;
  previousCustomers: number;
  currentCustomers: number;
  /** Units ordered, including units returned later. */
  previousQuantity: number;
  currentQuantity: number;
  previousGrossProfit: number;
  currentGrossProfit: number;
  previousGrossMargin: number | null;
  currentGrossMargin: number | null;
  status: PerformanceStatus;
}

export interface SalesBreakdownItem extends SalesMetrics {
  /** Can be passed back as the matching filter value. */
  groupId: string;
  groupName: string;
}

export interface SalesAnalysis {
  /** Null for overall analysis. */
  groupBy: SalesGroupBy | null;
  currentPeriod: SalesPeriod;
  previousPeriod: SalesPeriod;
  /** Distinct counts here are calculated independently of the breakdown. */
  summary: SalesMetrics;
  /** Largest revenue decline first. */
  breakdown: SalesBreakdownItem[];
  warnings: string[];
}

export interface SalesDecline
  extends Pick<
    SalesBreakdownItem,
    | "groupId"
    | "groupName"
    | "previousRevenue"
    | "currentRevenue"
    | "revenueChange"
    | "percentageChange"
    | "previousOrders"
    | "currentOrders"
    | "previousCustomers"
    | "currentCustomers"
    | "status"
  > {
  /** 1 is the largest loss in INR. */
  rank: number;
  /** The loss as a positive amount. */
  declineAmount: number;
  /** Share of totalDeclineAmount. */
  contributionPercentage: number | null;
}

export interface TopDeclines {
  groupBy: SalesGroupBy;
  currentPeriod: SalesPeriod;
  previousPeriod: SalesPeriod;
  /** Counts every declining group, including those beyond the limit. */
  totalDecliningGroups: number;
  /** Can exceed the overall net decline, because growing groups offset it. */
  totalDeclineAmount: number;
  limit: number;
  declines: SalesDecline[];
  warnings: string[];
}

/** How far the data supports the amount. It never rates the reason behind it. */
export type RootCauseConfidence = "Confirmed" | "Likely" | "Needs checking";

export interface RootCause {
  id: RootCauseId;
  title: string;
  /** Signed contribution to the revenue change, in INR. */
  impactAmount: number;
  direction: ImpactDirection;
  confidence: RootCauseConfidence;
  explanation: string;
  /** Figures behind the impact. Null when undefined, such as a rate with a zero base. */
  evidence: Record<string, number | null>;
  suggestedInvestigation: string;
}

export interface RootCauseSummary {
  previousRevenue: number;
  currentRevenue: number;
  revenueChange: number;
  percentageChange: number | null;
  previousCustomers: number;
  currentCustomers: number;
  lostCustomers: number;
  newCustomers: number;
  retainedCustomers: number;
  /** Lost customers as a percentage of previous customers. */
  churnRate: number | null;
}

export interface RootCauseReconciliation {
  explainedChange: number;
  unexplainedChange: number;
  isReconciled: boolean;
}

export interface RootCauseAnalysis {
  currentPeriod: SalesPeriod;
  previousPeriod: SalesPeriod;
  summary: RootCauseSummary;
  /** Always all six: largest loss first, then largest gain, then neutral. */
  causes: RootCause[];
  reconciliation: RootCauseReconciliation;
  warnings: string[];
}

/** One cause in context. Reconciliation still covers all six causes. */
export interface RootCauseDetails extends Omit<RootCauseAnalysis, "causes"> {
  cause: RootCause;
}
