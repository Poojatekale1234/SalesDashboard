import type { NextRequest } from "next/server";
import { getChurn } from "../../../../services/churn.service";
import type { ChurnAnalysis } from "../../../../types/customer";
import type { SalesErrorResponse, SalesSuccessResponse } from "../../../../types/sales";
import { churnQuerySchema } from "../../../../validations/customer";
import { parseQuery } from "../../../../validations/sales";

export async function GET(request: NextRequest) {
  const parsed = parseQuery(churnQuerySchema, request.url);

  if (!parsed.success) {
    const body: SalesErrorResponse = {
      success: false,
      message: "Invalid query parameters",
      errors: parsed.errors,
    };
    return Response.json(body, { status: 400 });
  }

  try {
    const body: SalesSuccessResponse<ChurnAnalysis> = {
      success: true,
      message: "Customer churn fetched successfully",
      data: await getChurn(parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/customers/churn failed:", error);
    const body: SalesErrorResponse = { success: false, message: "Failed to fetch customer churn" };
    return Response.json(body, { status: 500 });
  }
}
