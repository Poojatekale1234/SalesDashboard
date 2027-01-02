import type { NextRequest } from "next/server";
import { getRootCause } from "../../../../services/rootCause.service";
import type {
  RootCauseDetails,
  SalesErrorResponse,
  SalesSuccessResponse,
} from "../../../../types/sales";
import { parseQuery, rootCauseIdSchema, rootCausesQuerySchema } from "../../../../validations/sales";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = rootCauseIdSchema.safeParse((await params).id);
  if (!id.success) {
    const body: SalesErrorResponse = { success: false, message: "Root cause not found" };
    return Response.json(body, { status: 404 });
  }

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
    const body: SalesSuccessResponse<RootCauseDetails> = {
      success: true,
      message: "Root cause details fetched successfully",
      data: await getRootCause(id.data, parsed.data),
    };
    return Response.json(body);
  } catch (error) {
    // Details stay in the server log and never reach the client.
    console.error("GET /api/root-causes/[id] failed:", error);
    const body: SalesErrorResponse = {
      success: false,
      message: "Failed to fetch root cause details",
    };
    return Response.json(body, { status: 500 });
  }
}
