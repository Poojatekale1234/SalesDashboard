import type { NextRequest } from "next/server";
import { getCustomerOrders } from "../../../../../services/customer.service";
import type { CustomerOrders } from "../../../../../types/customer";
import type { SalesErrorResponse, SalesSuccessResponse } from "../../../../../types/sales";
import { customerIdSchema, customerOrdersQuerySchema } from "../../../../../validations/customer";
import { parseQuery } from "../../../../../validations/sales";

function notFound() {
  const body: SalesErrorResponse = { success: false, message: "Customer not found" };
  return Response.json(body, { status: 404 });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = customerIdSchema.safeParse((await params).id);
  if (!id.success) return notFound();

  const parsed = parseQuery(customerOrdersQuerySchema, request.url);
  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const data = await getCustomerOrders(id.data, parsed.data);
    if (!data) return notFound();
    const body: SalesSuccessResponse<CustomerOrders> = {
      success: true,
      message: "Customer orders fetched successfully",
      data,
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/customers/[id]/orders failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch customer orders" };
    return Response.json(body, { status: 500 });
  }
}
