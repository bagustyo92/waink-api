import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Logger, ScanImagePayload } from "../ports.js";
import { CarIdentitySchema, type CarIdentity } from "../scan/schema.js";

export const MAX_SCAN_PAYLOAD_BYTES = 1_572_864; // 1.5 MiB
export const MAX_JSON_REFRESH_BYTES = 16_384; // 16 KiB

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

const SlugRefreshBodySchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  identity: CarIdentitySchema.optional(),
  forceRefresh: z.literal(true).optional().default(true),
});

export type ParsedScanPayload =
  | {
      kind: "image";
      /** Single-use accessor; calling consumeImage() transfers ownership and drops reference from middleware state. */
      consumeImage(): ScanImagePayload | null;
      forceRefresh: boolean;
    }
  | {
      kind: "slug_refresh";
      slug: string;
      identity?: CarIdentity;
      forceRefresh: true;
    };

export interface ScanPayloadVariables {
  parsedScan: ParsedScanPayload;
}

type ParseFailure = {
  ok: false;
  status: 400 | 413;
  error: "INVALID_REQUEST" | "PAYLOAD_TOO_LARGE";
  message: string;
};

type ParseSuccess =
  | {
      ok: true;
      kind: "image";
      image: ScanImagePayload;
      forceRefresh: boolean;
    }
  | {
      ok: true;
      kind: "slug_refresh";
      slug: string;
      identity?: CarIdentity;
      forceRefresh: true;
    };

function payloadTooLarge(message?: string): ParseFailure {
  return {
    ok: false,
    status: 413,
    error: "PAYLOAD_TOO_LARGE",
    message: message ?? "Ukuran gambar melebihi batas maksimal 1.5 MB.",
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

async function parseJsonSlugRefresh(
  c: Context,
): Promise<ParseSuccess | ParseFailure> {
  const contentLengthHeader = c.req.header("Content-Length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_JSON_REFRESH_BYTES
    ) {
      return payloadTooLarge("Payload refresh terlalu besar.");
    }
  }

  let rawText: string;
  try {
    rawText = await c.req.text();
  } catch {
    return invalidRequest("Body JSON tidak dapat dibaca.");
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_REFRESH_BYTES) {
    return payloadTooLarge("Payload refresh terlalu besar.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return invalidRequest("Body JSON refresh tidak valid.");
  }

  const validated = SlugRefreshBodySchema.safeParse(parsedJson);
  if (!validated.success) {
    return invalidRequest("Parameter refresh slug atau identitas tidak valid.");
  }

  return {
    ok: true,
    kind: "slug_refresh",
    slug: validated.data.slug,
    identity: validated.data.identity,
    forceRefresh: true,
  };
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
    kind: "image",
    image: {
      bytes,
      mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
    },
    forceRefresh: parseForceRefreshFlag(formData.get("forceRefresh")),
  };
}

async function parseScanRequest(
  c: Context,
): Promise<ParseSuccess | ParseFailure> {
  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (contentType.includes("application/json")) {
    return parseJsonSlugRefresh(c);
  }
  if (contentType.includes("multipart/form-data")) {
    return parseMultipartScan(c);
  }
  return invalidRequest(
    "Gunakan Content-Type multipart/form-data dengan field 'image' atau application/json untuk refresh.",
  );
}

export function scanPayloadMiddleware(
  logger: Logger,
): MiddlewareHandler<{ Variables: ScanPayloadVariables }> {
  return async (c, next) => {
    const parsed = await parseScanRequest(c);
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

    if (parsed.kind === "slug_refresh") {
      c.set("parsedScan", {
        kind: "slug_refresh",
        slug: parsed.slug,
        identity: parsed.identity,
        forceRefresh: true,
      });
      await next();
      return;
    }

    let heldImage: ScanImagePayload | null = parsed.image;
    c.set("parsedScan", {
      kind: "image",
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
