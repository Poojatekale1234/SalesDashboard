import type { SalesPagination, SalesPeriod } from "./sales";

/** Amounts are in INR and count completed orders only. */
export interface CustomerProfile {
  customerId: string;
  region: string;
  state: string;
  city: string;
  segment: string;
}

export interface CustomerRecord extends CustomerProfile {
  totalSales: number;
  totalOrders: number;
  /** YYYY-MM-DD, or null when the customer has no completed order. */
  lastPurchaseDate: string | null;
}

export interface CustomerList {
  customers: CustomerRecord[];
  pagination: SalesPagination;
}

/** One customer's activity in the two compared quarters, within the filters. */
export interface CustomerActivity extends CustomerProfile {
  previousSales: number;
  currentSales: number;
  previousOrders: number;
  currentOrders: number;
  /** YYYY-MM-DD, the latest purchase within the two quarters. */
  lastPurchaseDate: string;
}

interface ComparedPeriods {
  currentPeriod: SalesPeriod;
  previousPeriod: SalesPeriod;
  warnings: string[];
}

/** Every active customer is in exactly one group. */
export interface CustomerGroups extends ComparedPeriods {
  /** Bought in the previous quarter only. Highest previous sales first. */
  lost: CustomerActivity[];
  /** Bought in the current quarter but not the previous one. Highest current sales first. */
  added: CustomerActivity[];
  /** Bought in both quarters. Highest current sales first. */
  retained: CustomerActivity[];
}

export interface RankedCustomer extends CustomerActivity {
  /** 1 has the highest sales. */
  rank: number;
}

export interface CustomerGroupList extends ComparedPeriods {
  /** Sales of the whole group, not only this page. */
  totalSales: number;
  customers: RankedCustomer[];
  pagination: SalesPagination;
}

export interface ChurnAnalysis extends ComparedPeriods {
  previousCustomers: number;
  currentCustomers: number;
  lostCustomers: number;
  newCustomers: number;
  retainedCustomers: number;
  /** Lost customers as a percentage of previous customers, or null when there were none. */
  churnRate: number | null;
  /** What lost customers spent in the previous quarter. */
  lostSales: number;
  /** What new customers spent in the current quarter. */
  newSales: number;
}

export interface CustomerOrderLine {
  orderLineId: string;
  productId: string;
  productName: string;
  category: string;
  quantity: number;
  listAmount: number;
  discountAmount: number;
  /** Already net of discounts and refunds. */
  netSales: number;
  paymentStatus: string;
}

export interface CustomerOrder {
  orderId: string;
  /** YYYY-MM-DD */
  orderDate: string;
  /** YYYY-MM-DD, or null when the order was never invoiced. */
  invoiceDate: string | null;
  /** Cancelled orders are listed but add nothing to sales. */
  orderStatus: string;
  channel: string;
  paymentMethod: string;
  netSales: number;
  lines: CustomerOrderLine[];
}

export interface CustomerOrders {
  customer: CustomerProfile;
  /** Covers all of the customer's orders, not only this page. */
  summary: {
    totalOrders: number;
    completedOrders: number;
    totalSales: number;
  };
  /** Newest first. */
  orders: CustomerOrder[];
  pagination: SalesPagination;
}
