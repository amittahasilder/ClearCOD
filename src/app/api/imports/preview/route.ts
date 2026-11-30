import { MAX_MULTIPART_REQUEST_BYTES } from "@/lib/csv/preview-types";
import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import { generateCsvImportPreview } from "@/server/services/import-preview";
import { requireOrganizationPermission } from "@/server/services/organization-context";

const ALLOWED_MULTIPART_FIELDS = new Set(["file", "courierId", "adapterId"]);

async function readBoundedRequestBytes(
  request: Request,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false }> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength) {
    const parsed = Number(rawContentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false };
    }
  }

  const reader = request.body?.getReader();
  if (!reader) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: combined };
}

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);

  // 1. Same-origin CSRF check
  const originCheck = validateSameOriginRequest(
    request.headers,
    process.env.BETTER_AUTH_URL,
  );
  if (!originCheck.ok) {
    return apiError({
      code: "INVALID_ORIGIN",
      message: "Cross-origin requests are not permitted.",
      status: 403,
      requestId,
    });
  }

  // 1b. Authenticate & authorize BEFORE reading any multipart upload bytes
  try {
    await requireOrganizationPermission(request.headers, "imports:preview");
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }

  // 2. Require multipart/form-data
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return apiError({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Content-Type must be multipart/form-data.",
      status: 415,
      requestId,
    });
  }

  // 3. Enforce hard request byte limit BEFORE buffering multipart form data
  const bounded = await readBoundedRequestBytes(
    request,
    MAX_MULTIPART_REQUEST_BYTES,
  );
  if (!bounded.ok) {
    return apiError({
      code: "PAYLOAD_TOO_LARGE",
      message: "Uploaded request exceeds the maximum allowed 5 MiB CSV limit.",
      status: 413,
      requestId,
    });
  }

  let formData: FormData;
  try {
    const bodyBuffer = bounded.bytes.buffer.slice(
      bounded.bytes.byteOffset,
      bounded.bytes.byteOffset + bounded.bytes.byteLength,
    ) as ArrayBuffer;
    const tempResponse = new Response(bodyBuffer, {
      headers: { "content-type": contentType },
    });
    formData = await tempResponse.formData();
  } catch {
    return apiError({
      code: "INVALID_INPUT",
      message: "Unable to parse multipart/form-data payload.",
      status: 400,
      requestId,
    });
  }

  // 4. Reject unexpected fields and extra file parts strictly
  let uploadedFile: File | null = null;
  let fileCount = 0;
  let courierId: string | null = null;
  let adapterId: string | null = null;

  for (const [key, value] of formData.entries()) {
    if (!ALLOWED_MULTIPART_FIELDS.has(key)) {
      return apiError({
        code: "INVALID_INPUT",
        message: `Unexpected form field "${key}" is not permitted.`,
        status: 400,
        requestId,
      });
    }

    if (key === "file") {
      fileCount += 1;
      if (fileCount > 1) {
        return apiError({
          code: "INVALID_INPUT",
          message: "Only a single CSV file may be uploaded per preview request.",
          status: 400,
          requestId,
        });
      }
      if (!(value instanceof File)) {
        return apiError({
          code: "INVALID_INPUT",
          message: "The 'file' part must be an uploaded CSV file.",
          status: 400,
          requestId,
        });
      }
      uploadedFile = value;
      continue;
    }

    if (typeof value !== "string") {
      return apiError({
        code: "INVALID_INPUT",
        message: `Field "${key}" must be a text value, not a file.`,
        status: 400,
        requestId,
      });
    }

    if (key === "courierId") {
      if (courierId !== null) {
        return apiError({
          code: "INVALID_INPUT",
          message: "Duplicate courierId field is not permitted.",
          status: 400,
          requestId,
        });
      }
      courierId = value.trim();
    } else if (key === "adapterId") {
      if (adapterId !== null) {
        return apiError({
          code: "INVALID_INPUT",
          message: "Duplicate adapterId field is not permitted.",
          status: 400,
          requestId,
        });
      }
      adapterId = value.trim();
    }
  }

  if (!uploadedFile) {
    return apiError({
      code: "INVALID_INPUT",
      message: "A CSV file upload is required.",
      status: 400,
      requestId,
    });
  }
  if (!courierId) {
    return apiError({
      code: "INVALID_INPUT",
      message: "courierId is required.",
      status: 400,
      requestId,
    });
  }
  if (!adapterId) {
    return apiError({
      code: "INVALID_INPUT",
      message: "adapterId is required.",
      status: 400,
      requestId,
    });
  }

  try {
    const fileBytes = new Uint8Array(await uploadedFile.arrayBuffer());
    const preview = await generateCsvImportPreview(request.headers, {
      filename: uploadedFile.name || "uploaded.csv",
      mimeType: uploadedFile.type || "",
      bytes: fileBytes,
      courierId,
      adapterId,
    });
    return apiSuccess({ preview }, { requestId });
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function GET(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function PUT(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function PATCH(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function DELETE(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}
