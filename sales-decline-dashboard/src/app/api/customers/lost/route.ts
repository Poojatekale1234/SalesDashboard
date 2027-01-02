import type { NextRequest } from "next/server";
import { getLostCustomers } from "../../../../services/customer.service";
import type { CustomerGroupList } from "../../../../types/customer";
import type { SalesErrorResponse, SalesSuccessResponse } from "../../../../types/sales";
import { customerGroupQuerySchema } from "../../../../validations/customer";
import { parseQuery } from "../../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(customerGroupQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<CustomerGroupList> = {
      success: true,
      message: "Lost customers fetched successfully",
      data: await getLostCustomers(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/customers/lost failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch lost customers" };
    return Response.json(body, { status: 500 });
  }
}
