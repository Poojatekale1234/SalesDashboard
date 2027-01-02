import type { NextRequest } from "next/server";
import { getSalesAnalysis } from "../../../../services/sales.service";
import type {
  SalesAnalysis,
  SalesErrorResponse,
  SalesSuccessResponse,
} from "../../../../types/sales";
import { parseQuery, salesAnalysisQuerySchema } from "../../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(salesAnalysisQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<SalesAnalysis> = {
      success: true,
      message: "Sales analysis fetched successfully",
      data: await getSalesAnalysis(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/sales/analysis failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch sales analysis" };
    return Response.json(body, { status: 500 });
  }
}
