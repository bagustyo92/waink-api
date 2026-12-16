import type { Context, MiddlewareHandler } from "hono";
import type { Logger, ScanImagePayload } from "../ports.js";

export const MAX_SCAN_PAYLOAD_BYTES = 1_572_864; // 1.5 MiB

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export interface ParsedScanPayload {
  /** Single-use accessor; calling consumeImage() transfers ownership and drops reference from middleware state. */
  consumeImage(): ScanImagePayload | null;
  forceRefresh: boolean;
}

export interface ScanPayloadVariables {
  parsedScan: ParsedScanPayload;
}

type ParseFailure = {
  ok: false;
  status: 400 | 413;
  error: "INVALID_REQUEST" | "PAYLOAD_TOO_LARGE";
  message: string;
};

type ParseSuccess = {
  ok: true;
  image: ScanImagePayload;
  forceRefresh: boolean;
};

function payloadTooLarge(): ParseFailure {
  return {
    ok: false,
    status: 413,
    error: "PAYLOAD_TOO_LARGE",
    message: "Ukuran gambar melebihi batas maksimal 1.5 MB.",
  };
}

function invalidRequest(message: string): ParseFailure {
  return {
    ok: false,
    status: 400,
    error: "INVALID_REQUEST",
    message,
  };
}

function parseForceRefreshFlag(raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    return normalized === "true" || normalized === "1";
  }
  return false;
}

async function parseMultipartScan(
  c: Context,
): Promise<ParseSuccess | ParseFailure> {
  const contentLengthHeader = c.req.header("Content-Length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_SCAN_PAYLOAD_BYTES
    ) {
      return payloadTooLarge();
    }
  }

  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (!contentType.includes("multipart/form-data")) {
    return invalidRequest(
      "Gunakan Content-Type multipart/form-data dengan field 'image'.",
    );
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return invalidRequest("Body multipart/form-data tidak valid.");
  }

  const imageEntry = formData.get("image");
  if (!(imageEntry instanceof File)) {
    return invalidRequest("Field file 'image' wajib disertakan.");
  }

  if (imageEntry.size === 0) {
    return invalidRequest("File gambar kosong.");
  }

  if (imageEntry.size > MAX_SCAN_PAYLOAD_BYTES) {
    return payloadTooLarge();
  }

  const mimeType = (imageEntry.type || "image/jpeg").toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    return invalidRequest("Format gambar harus JPEG, PNG, atau WebP.");
  }

  const bytes = new Uint8Array(await imageEntry.arrayBuffer());
  if (bytes.byteLength > MAX_SCAN_PAYLOAD_BYTES) {
    bytes.fill(0);
    return payloadTooLarge();
  }

  return {
    ok: true,
    image: {
      bytes,
      mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
    },
    forceRefresh: parseForceRefreshFlag(formData.get("forceRefresh")),
  };
}

export function scanPayloadMiddleware(
  logger: Logger,
): MiddlewareHandler<{ Variables: ScanPayloadVariables }> {
  return async (c, next) => {
    const parsed = await parseMultipartScan(c);
    if (!parsed.ok) {
      logger.warn("scan_payload_rejected", {
        status: parsed.status,
        error: parsed.error,
      });
      return c.json(
        { error: parsed.error, message: parsed.message },
        parsed.status,
      );
    }

    let heldImage: ScanImagePayload | null = parsed.image;
    c.set("parsedScan", {
      consumeImage: () => {
        const current = heldImage;
        heldImage = null;
        return current;
      },
      forceRefresh: parsed.forceRefresh,
    });

    try {
      await next();
    } finally {
      if (heldImage) {
        heldImage.bytes.fill(0);
        heldImage = null;
      }
    }
  };
}
