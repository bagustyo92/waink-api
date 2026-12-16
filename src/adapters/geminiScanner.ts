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
  type CarFeatures,
} from "../scan/schema.js";
import type { NormalizedCarIdentity } from "../scan/slug.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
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

function isRetryableModelError(err: unknown): boolean {
  const status = extractUpstreamStatus(err);
  return status === 503 || status === 502 || status === 500 || status === 429 || status === 404;
}

function shouldFallbackFromGrounding(err: unknown): boolean {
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

const VISION_SYSTEM_PROMPT = `You are an Indonesian automotive exterior identification engine.
STRICT PRIVACY RULES (UU PDP):
- Identify ONLY the car exterior body (silhouette, headlights, grille, taillights, wheels, badges).
- COMPLETELY IGNORE and NEVER read, transcribe, or mention license plates, people, or faces.

Return STRICT JSON matching the schema:
- isCar: true only if a passenger car/SUV/MPV/hatchback/sedan/EV is clearly visible.
- make: Indonesian-market brand name (e.g. "Toyota", "Honda", "Mitsubishi", "Daihatsu", "Suzuki", "Hyundai", "Wuling").
- model: Model name sold in Indonesia (e.g. "Xpander Cross", "Avanza", "Brio", "Kijang Innova Reborn", "HR-V").
- generation: Short generation label like "Gen 1", "Gen 2", "Gen 3".
- yearStart, yearEnd: Production model-year span in Indonesia for that visible facelift/generation (integers).
- bodyType: Short category like "Low MPV", "Low SUV", "Compact SUV", "MPV", "SUV", "Hatchback", "City Car", "Sedan", "Micro EV".
- confidence: 0.0 to 1.0. Set < 0.55 if blurry, occluded, too far, or ambiguous.`;

function buildEnrichmentPrompt(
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
3. Provide 4–8 observed CASH listing prices in "pricing.samples" (integer IDR, e.g. 215000000) with short notes, plus clean "usedMin", "usedMax", and 2–4 trim "variants".
4. Include "launchNewRange" (e.g. "267jt - 286jt"), "stillSoldNew" (boolean: is this model family still sold brand new by official ATPM in Indonesia?), and "currentNewOtr" (e.g. "~325jt" or null if discontinued).

RATING & INDONESIAN OWNERSHIP COST:
- "ratingEstimate": realistic Indonesian buyer/reviewer score from 1.0 to 5.0 (1 decimal, e.g. 4.4) reflecting reliability, value, and market reputation.
- "ownershipCost": practical Indonesian ownership cost ranges in compact IDR strings:
  - "taxAnnualIdr": estimasi pajak PKB tahunan (e.g. "Rp 2,8jt - 3,6jt / thn")
  - "serviceAnnualIdr": estimasi servis rutin berkala per tahun (e.g. "Rp 2,5jt - 4jt / thn")
  - "fuelMonthlyIdr": estimasi biaya BBM/listrik per bulan asumsi 1.000 km/bln (e.g. "Rp 850rb - 1,1jt / bln")
  - "notes": 1 short Indonesian note (max 90 chars, e.g. "Pajak progresif & wilayah dapat berbeda").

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
    "fuelEconomy": "12-15 km/L"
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

export function createGeminiCarScanner(options: {
  apiKey: string;
  model?: string;
}): {
  vision: CarVisionIdentifier;
  enricher: CarMarketEnricher;
} {
  const ai = new GoogleGenAI({ apiKey: options.apiKey });
  const primaryModel = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const candidateModels = [
    primaryModel,
    ...FALLBACK_GEMINI_MODELS.filter((candidate) => candidate !== primaryModel),
  ];
  let groundingDisabledUntilMs = 0;

  async function generateWithFallback(
    buildParams: (model: string) => Parameters<typeof ai.models.generateContent>[0],
  ) {
    let lastError: unknown;
    for (const candidateModel of candidateModels) {
      try {
        return await ai.models.generateContent(buildParams(candidateModel));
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
        const response = await generateWithFallback((model) => ({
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
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                isCar: { type: Type.BOOLEAN },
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
        }));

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

      const canTryGrounding = Date.now() >= groundingDisabledUntilMs;
      if (canTryGrounding) {
        try {
          const groundedResponse = await ai.models.generateContent({
            model: primaryModel,
            contents: prompt,
            config: {
              temperature: 0.2,
              tools: [{ googleSearch: {} }],
            },
          });
          text = groundedResponse.text ?? "";
        } catch (err) {
          if (!shouldFallbackFromGrounding(err)) {
            throw err;
          }
          groundingDisabledUntilMs = Date.now() + GROUNDING_COOLDOWN_MS;
        }
      }

      if (!text.trim()) {
        const directResponse = await generateWithFallback((model) => ({
          model,
          contents: prompt,
          config: {
            temperature: 0.2,
            responseMimeType: "application/json",
          },
        }));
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
