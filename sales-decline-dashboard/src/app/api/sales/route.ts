import type { NextRequest } from "next/server";
import { getSales } from "../../../services/sales.service";
import type { SalesErrorResponse, SalesList, SalesSuccessResponse } from "../../../types/sales";
import { parseQuery, salesListQuerySchema } from "../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(salesListQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<SalesList> = {
      success: true,
      message: "Sales fetched successfully",
      data: await getSales(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/sales failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch sales" };
    return Response.json(body, { status: 500 });
  }
}
