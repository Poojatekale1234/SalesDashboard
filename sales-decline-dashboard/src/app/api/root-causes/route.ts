import type { NextRequest } from "next/server";
import { getRootCauses } from "../../../services/rootCause.service";
import type {
  RootCauseAnalysis,
  SalesErrorResponse,
  SalesSuccessResponse,
} from "../../../types/sales";
import { parseQuery, rootCausesQuerySchema } from "../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(rootCausesQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<RootCauseAnalysis> = {
      success: true,
      message: "Root causes fetched successfully",
      data: await getRootCauses(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/root-causes failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch root causes" };
    return Response.json(body, { status: 500 });
  }
}
