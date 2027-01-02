import type { NextRequest } from "next/server";
import { getTopDeclines } from "../../../../services/sales.service";
import type {
  SalesErrorResponse,
  SalesSuccessResponse,
  TopDeclines,
} from "../../../../types/sales";
import { parseQuery, topDeclinesQuerySchema } from "../../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(topDeclinesQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<TopDeclines> = {
      success: true,
      message: "Top sales declines fetched successfully",
      data: await getTopDeclines(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/sales/top-declines failed:", error);
    const body: SalesErrorResponse = {
      success: false,
      message: "Failed to fetch top sales declines",
    };
    return Response.json(body, { status: 500 });
  }
}
