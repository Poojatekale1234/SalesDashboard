import type { NextRequest } from "next/server";
import { getCustomers } from "../../../services/customer.service";
import type { CustomerList } from "../../../types/customer";
import type { SalesErrorResponse, SalesSuccessResponse } from "../../../types/sales";
import { customerListQuerySchema } from "../../../validations/customer";
import { parseQuery } from "../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(customerListQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<CustomerList> = {
      success: true,
      message: "Customers fetched successfully",
      data: await getCustomers(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/customers failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch customers" };
    return Response.json(body, { status: 500 });
  }
}
