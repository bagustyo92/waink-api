import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import type {
  CarMarketEnricher,
  CarVisionIdentifier,
  EnrichedCarDetails,
  ScanImagePayload,
  VisionIdentification,
} from "../ports.js";
import {
  CarFeaturesSchema,
  CarSpecsSchema,
  OwnershipCostSchema,
  PriceVariantSchema,
  VehicleTypeSchema,
  type CarFeatures,
} from "../scan/schema.js";
import type { NormalizedCarIdentity } from "../scan/slug.js";

export const DEFAULT_VISION_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_ENRICH_MODEL = "gemini-3.1-flash-lite";
export const DEFAULT_VISION_TIMEOUT_MS = 9_000;
export const DEFAULT_ENRICH_TIMEOUT_MS = 10_000;

const VISION_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
] as const;

const ENRICH_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
] as const;

const GROUNDING_COOLDOWN_MS = 10 * 60 * 1000;

function extractUpstreamStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  return undefined;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    err.name === "AbortError" ||
    err.name === "TimeoutError" ||
    /abort|timed?\s*out/i.test(err.message)
  );
}

function isRetryableModelError(err: unknown): boolean {
  if (isAbortOrTimeoutError(err)) {
    return true;
  }
  const status = extractUpstreamStatus(err);
  return (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    status === 429 ||
    status === 404
  );
}

function shouldFallbackFromGrounding(err: unknown): boolean {
  if (isAbortOrTimeoutError(err)) {
    return true;
  }
  const status = extractUpstreamStatus(err);
  if (status === 429 || status === 403 || status === 400 || status === 404) {
    return true;
  }
  if (err instanceof Error) {
    return /quota|429|grounding|google_search|tool/i.test(err.message);
  }
  return false;
}

const VisionOutputSchema = z.object({
  isCar: z.boolean(),
  vehicleType: VehicleTypeSchema.default("car"),
  make: z.string().default(""),
  model: z.string().default(""),
  generation: z.string().default("Gen 1"),
  yearStart: z.number().int().default(2020),
  yearEnd: z.number().int().default(2024),
  bodyType: z.string().default("Mobil"),
  confidence: z.number().min(0).max(1),
});

const EnrichedOutputSchema = z.object({
  pricing: z.object({
    usedMin: z.number().nonnegative(),
    usedMax: z.number().nonnegative(),
    samples: z
      .array(
        z.object({
          priceIdr: z.number().nonnegative(),
          note: z.string().optional(),
        }),
      )
      .default([]),
    variants: z.array(PriceVariantSchema).default([]),
    launchNewRange: z.string().min(1),
    stillSoldNew: z.boolean(),
    currentNewOtr: z
      .string()
      .nullable()
      .optional()
      .transform((value) => {
        if (typeof value !== "string") {
          return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      }),
  }),
  specs: CarSpecsSchema,
  features: CarFeaturesSchema,
  ratingEstimate: z
    .number()
    .min(1)
    .max(5)
    .nullable()
    .optional()
    .transform((value) =>
      typeof value === "number" && Number.isFinite(value)
        ? Number(value.toFixed(1))
        : null,
    ),
  ownershipCost: OwnershipCostSchema.optional(),
  pros: z.array(z.string().min(1)).default([]),
  cons: z.array(z.string().min(1)).default([]),
});

function extractJsonText(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

const VISION_SYSTEM_PROMPT = `You are an Indonesian automotive exterior identification engine for BOTH cars and motorcycles.
STRICT PRIVACY RULES (UU PDP):
- Identify ONLY the vehicle exterior body (silhouette, headlights, grille, fairings, taillights, wheels, badges).
- COMPLETELY IGNORE and NEVER read, transcribe, or mention license plates, people, riders, or faces.

Return STRICT JSON matching the schema:
- isCar: true if EITHER a passenger car/SUV/MPV/hatchback/sedan/pickup/EV OR a motorcycle/scooter/underbone/sportbike/electric motorbike is clearly visible.
- vehicleType: "car" for 4-wheeled cars/SUVs/MPVs/EVs, or "motorcycle" for 2-wheeled motorcycles/scooters/matic/sport/trail/electric motorbikes.
- make: Indonesian-market brand name (Cars: "Toyota", "Honda", "Mitsubishi", "Daihatsu", "Suzuki", "Hyundai", "Wuling", "BYD", "Chery"; Motorcycles: "Honda", "Yamaha", "Kawasaki", "Suzuki", "Vespa", "Alva", "Polytron", "Ducati", "BMW Motorrad").
- model: Model name sold in Indonesia (Cars: "Xpander Cross", "Avanza", "Brio", "Kijang Innova Reborn", "HR-V"; Motorcycles: "Vario 160", "NMAX", "BeAT", "PCX 160", "Aerox 155", "Scoopy", "Ninja 250", "Sprint 150").
- generation: Short generation label like "Gen 1", "Gen 2", "Gen 3".
- yearStart, yearEnd: Production model-year span in Indonesia for that visible facelift/generation (integers).
- bodyType: Short category (Cars: "Low MPV", "Low SUV", "Compact SUV", "MPV", "SUV", "Hatchback", "City Car", "Sedan", "Micro EV"; Motorcycles: "Matic 110cc", "Matic 125cc", "Matic 160cc", "Maxi Matic", "Retro Matic", "Sport Fairing", "Naked Sport", "Trail", "Bebek", "Motor Listrik").
- confidence: 0.0 to 1.0. Set < 0.55 if blurry, occluded, too far, or ambiguous.`;

function buildCarEnrichmentPrompt(
  identity: NormalizedCarIdentity,
  supplementalFeatures: CarFeatures | null,
): string {
  const supplementalContext = supplementalFeatures
    ? `\nSupplemental spec-sheet signals already parsed from Oto.com/Carmudi (verify & fill gaps):\n${JSON.stringify(supplementalFeatures)}`
    : "";

  return `You are an Indonesian automotive market analyst. Use Google Search to gather accurate Indonesian market data for:
Car: ${identity.make} ${identity.model} (${identity.generation}, ${identity.yearRange}, ${identity.bodyType})

STRICT PRICING RULES (IDR):
1. Target Indonesian used-car cash prices (OLX Indonesia, Mobil123, Oto.com, Carmudi Indonesia).
2. CASH PRICES ONLY! Strictly discard DP, TDP, Total DP, uang muka, angsuran, cicilan, or credit-package prices.
3. Provide 4-8 observed CASH listing prices in "pricing.samples" (integer IDR, e.g. 215000000) with short notes, plus clean "usedMin", "usedMax", and 2-4 trim "variants".
4. Include "launchNewRange" (e.g. "267jt - 286jt"), "stillSoldNew" (boolean: is this model family still sold brand new by official ATPM in Indonesia?), and "currentNewOtr" (e.g. "~325jt" or null if discontinued).

FUEL ECONOMY & OWNERSHIP COST:
- "specs.fuelEconomy": clear realistic Indonesian combined average consumption, e.g. "~13 km/L" or "12-15 km/L" (or "~7 km/kWh" for EV).
- "ratingEstimate": realistic Indonesian buyer/reviewer score from 1.0 to 5.0 (1 decimal, e.g. 4.4).
- "ownershipCost": practical Indonesian ownership cost ranges in compact IDR strings:
  - "taxAnnualIdr": estimasi pajak PKB tahunan (e.g. "Rp 2,8jt - 3,6jt / thn")
  - "serviceAnnualIdr": estimasi servis rutin berkala per tahun (e.g. "Rp 2,5jt - 4jt / thn")
  - "fuelMonthlyIdr": estimasi biaya BBM/listrik per bulan asumsi 1.000 km/bln (e.g. "Rp 850rb - 1,1jt / bln")
  - "notes": 1 short Indonesian note (max 90 chars).

GENERAL FEATURES (3 groups — status MUST be "standard", "trim_only", or "unavailable"):
- safety: Airbags, ABS/EBD/VSC/HSA, 360 Camera / BSM / ADAS (TSS / Honda Sensing / Diamond Sense).
- comfort: Keyless + Push Start, Power Backdoor, Sunroof/Panoramic, Cruise Control / ACC, EPB + Auto Hold, Auto AC.
- infotainment: Apple CarPlay / Android Auto, Head Unit touchscreen, Full LED Headlamp / DRL.
${supplementalContext}

Return ONLY a valid JSON object (no commentary) with this exact shape:
{
  "pricing": {
    "usedMin": 195000000,
    "usedMax": 245000000,
    "samples": [{ "priceIdr": 215000000, "note": "Cash 2020 AT" }],
    "variants": [{ "label": "AT Premium", "min": 215000000, "max": 245000000 }],
    "launchNewRange": "267jt - 286jt",
    "stillSoldNew": true,
    "currentNewOtr": "~325jt"
  },
  "specs": {
    "engine": "1.5L Bensin",
    "transmission": "MT/AT",
    "seats": 7,
    "fuelEconomy": "~13 km/L (12-15 km/L)"
  },
  "features": {
    "safety": [{ "name": "Dual Airbags + ASC/HSA", "status": "standard" }],
    "comfort": [{ "name": "Keyless + Push Start", "status": "standard" }],
    "infotainment": [{ "name": "Apple CarPlay / Android Auto", "status": "standard" }]
  },
  "ratingEstimate": 4.5,
  "ownershipCost": {
    "taxAnnualIdr": "Rp 3,2jt - 4,0jt / thn",
    "serviceAnnualIdr": "Rp 2,5jt - 4,0jt / thn",
    "fuelMonthlyIdr": "Rp 900rb - 1,2jt / bln",
    "notes": "Estimasi Jabodetabek; pajak progresif & gaya berkendara dapat berbeda."
  },
  "pros": ["Suspensi empuk", "Ground clearance 225mm"],
  "cons": ["Tarikan atas santai", "Rem belakang tromol"]
}`;
}

function buildMotorcycleEnrichmentPrompt(
  identity: NormalizedCarIdentity,
  supplementalFeatures: CarFeatures | null,
): string {
  const supplementalContext = supplementalFeatures
    ? `\nSupplemental spec-sheet signals already parsed from Oto.com (verify & fill gaps):\n${JSON.stringify(supplementalFeatures)}`
    : "";

  return `You are an Indonesian motorcycle market analyst. Use Google Search to gather accurate Indonesian market data for:
Motorcycle: ${identity.make} ${identity.model} (${identity.generation}, ${identity.yearRange}, ${identity.bodyType})

STRICT PRICING RULES (IDR):
1. Target Indonesian used-motorcycle CASH prices (OLX Indonesia, Facebook Marketplace Indonesia, Oto.com motor).
2. CASH PRICES ONLY! Strictly discard DP, angsuran, cicilan, or kredit motor prices.
3. Provide 4-8 observed CASH listing prices in "pricing.samples" (integer IDR, e.g. 24500000) with short notes, plus clean "usedMin", "usedMax", and 2-3 trim "variants" (e.g. CBS vs ABS, Standard vs Connected).
4. Include "launchNewRange" (e.g. "26jt - 29jt"), "stillSoldNew" (boolean: is this model family still sold brand new by official ATPM in Indonesia?), and "currentNewOtr" (e.g. "~31jt" or null if discontinued).

FUEL ECONOMY & OWNERSHIP COST:
- "specs.engine": compact cc + type (e.g. "155cc VVA", "160cc eSP+", "250cc 2-Silinder", "Motor Listrik 3kW").
- "specs.transmission": e.g. "CVT", "Manual 6-Speed", "Direct Drive EV".
- "specs.seats": 2 (or 1 for single-seater).
- "specs.fuelEconomy": clear realistic Indonesian combined average consumption, e.g. "~42 km/L" or "40-46 km/L" (or "~100 km/charge" for electric motorbike).
- "ratingEstimate": realistic Indonesian rider/reviewer score from 1.0 to 5.0 (1 decimal, e.g. 4.6).
- "ownershipCost": practical Indonesian motorcycle ownership cost ranges in compact IDR strings:
  - "taxAnnualIdr": estimasi pajak PKB motor tahunan (e.g. "Rp 350rb - 550rb / thn")
  - "serviceAnnualIdr": estimasi servis rutin + oli per tahun (e.g. "Rp 600rb - 1,1jt / thn")
  - "fuelMonthlyIdr": estimasi biaya BBM/charge per bulan asumsi 600 km/bln (e.g. "Rp 160rb - 220rb / bln")
  - "notes": 1 short Indonesian note (max 90 chars).

GENERAL FEATURES (3 groups — status MUST be "standard", "trim_only", or "unavailable"):
- safety: ABS / Dual-Channel ABS, CBS / Double Disc Brake, Traction Control (TCS / HSTC).
- comfort: Smart Key / Keyless, Idling Stop (ISS / SSS), Bagasi Luas / Helm-in, USB Charger.
- infotainment: Full Digital Speedometer, Y-Connect / RoadSync / Smartphone App, Full LED Lighting + Hazard.
${supplementalContext}

Return ONLY a valid JSON object (no commentary) with this exact shape:
{
  "pricing": {
    "usedMin": 23000000,
    "usedMax": 28500000,
    "samples": [{ "priceIdr": 25500000, "note": "Cash 2022 ABS" }],
    "variants": [{ "label": "CBS", "min": 23000000, "max": 25500000 }, { "label": "ABS", "min": 26000000, "max": 28500000 }],
    "launchNewRange": "26jt - 29jt",
    "stillSoldNew": true,
    "currentNewOtr": "~31jt"
  },
  "specs": {
    "engine": "155cc VVA",
    "transmission": "CVT",
    "seats": 2,
    "fuelEconomy": "~42 km/L"
  },
  "features": {
    "safety": [{ "name": "Dual-Channel ABS + TCS", "status": "trim_only" }],
    "comfort": [{ "name": "Smart Key / Keyless + USB Charger", "status": "standard" }],
    "infotainment": [{ "name": "Full Digital Panel + Full LED", "status": "standard" }]
  },
  "ratingEstimate": 4.6,
  "ownershipCost": {
    "taxAnnualIdr": "Rp 400rb - 550rb / thn",
    "serviceAnnualIdr": "Rp 700rb - 1,2jt / thn",
    "fuelMonthlyIdr": "Rp 180rb - 240rb / bln",
    "notes": "Estimasi Jabodetabek; biaya servis & BBM tergantung jarak tempuh."
  },
  "pros": ["Posisi duduk nyaman untuk harian & touring", "Tenaga responsif dengan VVA"],
  "cons": ["Bobot cukup berat saat parkir", "Suspensi belakang agak keras di jalan rusak"]
}`;
}

function buildEnrichmentPrompt(
  identity: NormalizedCarIdentity,
  supplementalFeatures: CarFeatures | null,
): string {
  if (identity.vehicleType === "motorcycle") {
    return buildMotorcycleEnrichmentPrompt(identity, supplementalFeatures);
  }
  return buildCarEnrichmentPrompt(identity, supplementalFeatures);
}

function buildCandidateList(
  primary: string,
  fallbacks: readonly string[],
): string[] {
  return [primary, ...fallbacks.filter((candidate) => candidate !== primary)];
}

export interface GeminiGenerateClient {
  models: {
    generateContent: GoogleGenAI["models"]["generateContent"];
  };
}

export function createGeminiCarScanner(options: {
  apiKey: string;
  model?: string;
  visionModel?: string;
  enrichModel?: string;
  enableGrounding?: boolean;
  visionTimeoutMs?: number;
  enrichTimeoutMs?: number;
  aiClient?: GeminiGenerateClient;
}): {
  vision: CarVisionIdentifier;
  enricher: CarMarketEnricher;
} {
  const ai: GeminiGenerateClient =
    options.aiClient ?? new GoogleGenAI({ apiKey: options.apiKey });

  const primaryVisionModel =
    options.visionModel?.trim() ||
    options.model?.trim() ||
    DEFAULT_VISION_MODEL;
  const primaryEnrichModel =
    options.enrichModel?.trim() ||
    options.model?.trim() ||
    DEFAULT_ENRICH_MODEL;
  const enableGrounding = options.enableGrounding ?? false;
  const visionTimeoutMs = options.visionTimeoutMs ?? DEFAULT_VISION_TIMEOUT_MS;
  const enrichTimeoutMs = options.enrichTimeoutMs ?? DEFAULT_ENRICH_TIMEOUT_MS;

  const visionCandidates = buildCandidateList(
    primaryVisionModel,
    VISION_FALLBACK_MODELS,
  );
  const enrichCandidates = buildCandidateList(
    primaryEnrichModel,
    ENRICH_FALLBACK_MODELS,
  );

  let groundingDisabledUntilMs = 0;

  async function runWithTimeout<T>(
    timeoutMs: number,
    execute: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    try {
      return await execute(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async function generateWithFallback(
    candidates: readonly string[],
    timeoutMs: number,
    buildParams: (
      model: string,
      abortSignal: AbortSignal,
    ) => Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  ) {
    let lastError: unknown;
    for (const candidateModel of candidates) {
      try {
        return await runWithTimeout(timeoutMs, (signal) =>
          ai.models.generateContent(buildParams(candidateModel, signal)),
        );
      } catch (err) {
        lastError = err;
        if (!isRetryableModelError(err)) {
          throw err;
        }
      }
    }
    throw lastError;
  }

  const vision: CarVisionIdentifier = {
    async identify(image: ScanImagePayload): Promise<VisionIdentification> {
      let base64Data: string | null = Buffer.from(image.bytes).toString(
        "base64",
      );
      try {
        const response = await generateWithFallback(
          visionCandidates,
          visionTimeoutMs,
          (model, abortSignal) => ({
            model,
            contents: [
              {
                role: "user",
                parts: [
                  { text: VISION_SYSTEM_PROMPT },
                  {
                    inlineData: {
                      mimeType: image.mimeType,
                      data: base64Data!,
                    },
                  },
                ],
              },
            ],
            config: {
              temperature: 0.1,
              responseMimeType: "application/json",
              abortSignal,
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  isCar: { type: Type.BOOLEAN },
                  vehicleType: {
                    type: Type.STRING,
                    enum: ["car", "motorcycle"],
                  },
                  make: { type: Type.STRING },
                  model: { type: Type.STRING },
                  generation: { type: Type.STRING },
                  yearStart: { type: Type.INTEGER },
                  yearEnd: { type: Type.INTEGER },
                  bodyType: { type: Type.STRING },
                  confidence: { type: Type.NUMBER },
                },
                required: [
                  "isCar",
                  "vehicleType",
                  "make",
                  "model",
                  "generation",
                  "yearStart",
                  "yearEnd",
                  "bodyType",
                  "confidence",
                ],
              },
            },
          }),
        );

        const text = response.text ?? "";
        const parsed = VisionOutputSchema.parse(
          JSON.parse(extractJsonText(text)),
        );
        return parsed;
      } finally {
        base64Data = null;
      }
    },
  };

  const enricher: CarMarketEnricher = {
    async enrich(
      identity: NormalizedCarIdentity,
      supplementalFeatures: CarFeatures | null,
    ): Promise<EnrichedCarDetails> {
      const prompt = buildEnrichmentPrompt(identity, supplementalFeatures);
      let text = "";

      const canTryGrounding =
        enableGrounding && Date.now() >= groundingDisabledUntilMs;
      if (canTryGrounding) {
        try {
          const groundedResponse = await runWithTimeout(
            enrichTimeoutMs,
            (abortSignal) =>
              ai.models.generateContent({
                model: primaryEnrichModel,
                contents: prompt,
                config: {
                  temperature: 0.2,
                  tools: [{ googleSearch: {} }],
                  abortSignal,
                },
              }),
          );
          text = groundedResponse.text ?? "";
        } catch (err) {
          if (!shouldFallbackFromGrounding(err)) {
            throw err;
          }
          groundingDisabledUntilMs = Date.now() + GROUNDING_COOLDOWN_MS;
        }
      }

      if (!text.trim()) {
        const directResponse = await generateWithFallback(
          enrichCandidates,
          enrichTimeoutMs,
          (model, abortSignal) => ({
            model,
            contents: prompt,
            config: {
              temperature: 0.2,
              responseMimeType: "application/json",
              abortSignal,
            },
          }),
        );
        text = directResponse.text ?? "";
      }

      const parsed = EnrichedOutputSchema.parse(
        JSON.parse(extractJsonText(text)),
      );

      return {
        pricing: {
          fallbackMin: Math.round(parsed.pricing.usedMin),
          fallbackMax: Math.round(parsed.pricing.usedMax),
          samples: parsed.pricing.samples,
          variants: parsed.pricing.variants,
          launchNewRange: parsed.pricing.launchNewRange,
          stillSoldNew: parsed.pricing.stillSoldNew,
          currentNewOtr: parsed.pricing.currentNewOtr,
        },
        specs: parsed.specs,
        features: parsed.features,
        ratingEstimate: parsed.ratingEstimate,
        ownershipCost: parsed.ownershipCost,
        pros: parsed.pros.slice(0, 4),
        cons: parsed.cons.slice(0, 4),
      };
    },
  };

  return { vision, enricher };
}
