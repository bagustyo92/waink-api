import * as cheerio from "cheerio";
import type { CarMetadataFetchResult, SpecFetcher } from "../ports.js";
import type {
  CarFeatures,
  CarRating,
  FeatureItem,
  FeatureStatus,
  VehicleType,
} from "../scan/schema.js";
import { buildOtoSearchFallbackUrl } from "../scan/quickLinks.js";
import { slugifyAscii, type NormalizedCarIdentity } from "../scan/slug.js";

interface FeatureMatcher {
  group: keyof CarFeatures;
  canonicalName: string;
  pattern: RegExp;
}

const STATUS_PRIORITY: Record<FeatureStatus, number> = {
  unavailable: 1,
  trim_only: 2,
  standard: 3,
};

const MODEL_SUFFIX_NOISE = new Set([
  "reborn",
  "bakpao",
  "lele",
  "joker",
  "gr",
  "sport",
  "rs",
  "hybrid",
  "turbo",
  "ultimate",
  "dakar",
  "satya",
  "vrz",
  "n7x",
  "prime",
  "alpha",
  "gk5",
  "ge8",
  "facelift",
  "all",
  "new",
  "grand",
]);

const FEATURE_MATCHERS: readonly FeatureMatcher[] = [
  // Safety & ADAS
  { group: "safety", canonicalName: "Airbags", pattern: /\bair\s*bags?\b/i },
  {
    group: "safety",
    canonicalName: "ABS / EBD / VSC / HSA",
    pattern: /\b(abs|cbs|ebd|vsc|esc|asc|tcs|hsa|hill\s*start|stability\s*control|traction\s*control)\b/i,
  },
  {
    group: "safety",
    canonicalName: "ADAS / 360 Camera",
    pattern:
      /\b(adas|tss|toyota\s*safety\s*sense|honda\s*sensing|diamond\s*sense|360\s*°?\s*cam|kamera\s*360|bsm|blind\s*spot)\b/i,
  },
  // Comfort & Convenience
  {
    group: "comfort",
    canonicalName: "Keyless + Push Start",
    pattern: /\b(keyless|smart\s*key|smart\s*entry|push\s*start|start\s*stop\s*button)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "Power Backdoor",
    pattern: /\b(power\s*backdoor|power\s*tailgate|kick\s*sensor)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "Sunroof / Panoramic",
    pattern: /\b(sunroof|panoramic|moonroof)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "Cruise Control",
    pattern: /\b(cruise\s*control|adaptive\s*cruise|\bacc\b)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "EPB + Auto Hold",
    pattern: /\b(epb|electric\s*parking\s*brake|auto\s*hold)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "Auto AC",
    pattern: /\b(auto\s*ac|automatic\s*climate|digital\s*ac)\b/i,
  },
  {
    group: "comfort",
    canonicalName: "Wireless / USB Charger",
    pattern: /\b(wireless\s*charg|usb\s*charg|power\s*outlet)\b/i,
  },
  // Infotainment & Lighting
  {
    group: "infotainment",
    canonicalName: "Apple CarPlay / Android Auto",
    pattern: /\b(carplay|android\s*auto|y-connect|roadsync)\b/i,
  },
  {
    group: "infotainment",
    canonicalName: "Touchscreen / Digital Panel",
    pattern: /\b(head\s*unit|layar\s*sentuh|touchscreen|panel\s*instrumen\s*digital|full\s*digital)\b/i,
  },
  {
    group: "infotainment",
    canonicalName: "Full LED Headlamp",
    pattern: /\b(led\s*headlamp|lampu\s*depan\s*led|full\s*led|\bdrl\b)\b/i,
  },
];

function classifyFeatureValue(rawValue: string): FeatureStatus | null {
  const val = rawValue.trim().toLowerCase();
  if (!val) {
    return null;
  }
  if (
    /\b(trim|varian|opsional|optional|tertentu|tipe\s*tertinggi|khusus)\b/i.test(
      val,
    )
  ) {
    return "trim_only";
  }
  if (
    /\b(tidak|tidak\s*ada|no|none|unavailable|false|tanpa)\b|^-$|^✕$|^x$/i.test(
      val,
    )
  ) {
    return "unavailable";
  }
  if (/\b(ya|ada|yes|standard|standar|true|tersedia)\b|^✓$|^✔$/i.test(val)) {
    return "standard";
  }
  return null;
}

interface RawSpecPair {
  name: string;
  value: string;
}

function parseJsonLdBlocks($: cheerio.CheerioAPI): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    const raw = $(element).text().trim();
    if (!raw) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length > 0) {
        const current = queue.shift();
        if (!current || typeof current !== "object") {
          continue;
        }
        const rec = current as Record<string, unknown>;
        records.push(rec);
        if (Array.isArray(rec["@graph"])) {
          queue.push(...rec["@graph"]);
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks gracefully
    }
  });
  return records;
}

function extractJsonLdPairs(
  records: readonly Record<string, unknown>[],
): RawSpecPair[] {
  const pairs: RawSpecPair[] = [];
  for (const record of records) {
    const props = record.additionalProperty;
    if (!Array.isArray(props)) {
      continue;
    }
    for (const prop of props) {
      if (!prop || typeof prop !== "object") {
        continue;
      }
      const item = prop as Record<string, unknown>;
      if (typeof item.name === "string" && item.value !== undefined) {
        pairs.push({ name: item.name, value: String(item.value) });
      }
    }
  }
  return pairs;
}

function extractJsonLdRating(
  records: readonly Record<string, unknown>[],
): CarRating | null {
  for (const record of records) {
    const agg =
      record.aggregateRating && typeof record.aggregateRating === "object"
        ? (record.aggregateRating as Record<string, unknown>)
        : record["@type"] === "AggregateRating"
          ? record
          : null;
    if (!agg) {
      continue;
    }
    const rawScore = Number(agg.ratingValue);
    if (!Number.isFinite(rawScore) || rawScore < 1 || rawScore > 5) {
      continue;
    }
    const rawCount =
      agg.reviewCount !== undefined
        ? Number(agg.reviewCount)
        : agg.ratingCount !== undefined
          ? Number(agg.ratingCount)
          : NaN;
    const reviewCount =
      Number.isFinite(rawCount) && rawCount >= 0
        ? Math.round(rawCount)
        : null;
    const score = Number(rawScore.toFixed(1));
    const sourceLabel =
      reviewCount && reviewCount > 0
        ? `${reviewCount} ulasan Oto.com`
        : "Oto.com";
    return {
      score,
      reviewCount,
      source: "oto",
      sourceLabel,
    };
  }
  return null;
}

function extractTablePairs($: cheerio.CheerioAPI): RawSpecPair[] {
  const pairs: RawSpecPair[] = [];

  $("tr").each((_index, row) => {
    const cells = $(row).find("th, td");
    if (cells.length < 2) {
      return;
    }
    const name = $(cells[0]).text().replace(/\s+/g, " ").trim();
    const value = $(cells[1]).text().replace(/\s+/g, " ").trim();
    if (name && value) {
      pairs.push({ name, value });
    }
  });

  $("dl").each((_index, list) => {
    const terms = $(list).find("dt");
    const defs = $(list).find("dd");
    const count = Math.min(terms.length, defs.length);
    for (let i = 0; i < count; i += 1) {
      const name = $(terms[i]).text().replace(/\s+/g, " ").trim();
      const value = $(defs[i]).text().replace(/\s+/g, " ").trim();
      if (name && value) {
        pairs.push({ name, value });
      }
    }
  });

  return pairs;
}

function extractFeaturesFromPairs(
  pairs: readonly RawSpecPair[],
): CarFeatures | null {
  if (pairs.length === 0) {
    return null;
  }

  const buckets: Record<keyof CarFeatures, Map<string, FeatureItem>> = {
    safety: new Map(),
    comfort: new Map(),
    infotainment: new Map(),
  };

  for (const pair of pairs) {
    const status = classifyFeatureValue(pair.value);
    if (!status) {
      continue;
    }
    for (const matcher of FEATURE_MATCHERS) {
      if (matcher.pattern.test(pair.name)) {
        const existing = buckets[matcher.group].get(matcher.canonicalName);
        // Never downgrade a stronger detected status (e.g. ABS: Ya + HSA: Tidak)
        if (
          !existing ||
          STATUS_PRIORITY[status] > STATUS_PRIORITY[existing.status]
        ) {
          buckets[matcher.group].set(matcher.canonicalName, {
            name: matcher.canonicalName,
            status,
          });
        }
        break;
      }
    }
  }

  const safety = Array.from(buckets.safety.values());
  const comfort = Array.from(buckets.comfort.values());
  const infotainment = Array.from(buckets.infotainment.values());

  if (safety.length === 0 && comfort.length === 0 && infotainment.length === 0) {
    return null;
  }

  return { safety, comfort, infotainment };
}

export function parseSpecHtmlFeatures(html: string): CarFeatures | null {
  if (!html || html.trim().length === 0) {
    return null;
  }
  const $ = cheerio.load(html);
  const jsonLdRecords = parseJsonLdBlocks($);
  const pairs = [...extractJsonLdPairs(jsonLdRecords), ...extractTablePairs($)];
  return extractFeaturesFromPairs(pairs);
}

export function parseOtoHtmlMetadata(html: string): {
  features: CarFeatures | null;
  rating: CarRating | null;
} {
  if (!html || html.trim().length === 0) {
    return { features: null, rating: null };
  }
  const $ = cheerio.load(html);
  const jsonLdRecords = parseJsonLdBlocks($);
  const pairs = [...extractJsonLdPairs(jsonLdRecords), ...extractTablePairs($)];
  return {
    features: extractFeaturesFromPairs(pairs),
    rating: extractJsonLdRating(jsonLdRecords),
  };
}

export function buildOtoCandidateModelSlugs(model: string): string[] {
  const fullSlug = slugifyAscii(model);
  if (!fullSlug) {
    return [];
  }

  const candidates: string[] = [fullSlug];
  const parts = fullSlug.split("-").filter(Boolean);

  // Strip known Indonesian generation/trim nicknames (e.g. kijang-innova-reborn -> kijang-innova)
  const stripped = parts.filter((part) => !MODEL_SUFFIX_NOISE.has(part));
  if (stripped.length > 0) {
    const strippedSlug = stripped.join("-");
    if (!candidates.includes(strippedSlug)) {
      candidates.push(strippedSlug);
    }
  }

  if (parts.length > 2) {
    const firstTwo = parts.slice(0, 2).join("-");
    if (!candidates.includes(firstTwo)) {
      candidates.push(firstTwo);
    }
  }

  if (parts.length > 1 && parts[0]) {
    if (!candidates.includes(parts[0])) {
      candidates.push(parts[0]);
    }
  }

  return candidates.slice(0, 3);
}

function isValidOtoModelPageUrl(
  rawUrl: string | undefined,
  makeSlug: string,
  section: "mobil-baru" | "motor-baru" = "mobil-baru",
): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== "https:" ||
      (parsed.hostname !== "www.oto.com" && parsed.hostname !== "oto.com")
    ) {
      return null;
    }
    if (!parsed.pathname.startsWith(`/${section}/${makeSlug}/`)) {
      return null;
    }
    return `https://www.oto.com${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export function createLightSpecFetcher(options?: {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  overallTimeoutMs?: number;
}): SpecFetcher {
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 1200;
  const overallTimeoutMs = options?.overallTimeoutMs ?? 2000;

  async function fetchHtml(
    url: string,
    customTimeoutMs = timeoutMs,
  ): Promise<{ html: string; finalUrl: string } | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), customTimeoutMs);
    try {
      const response = await fetchFn(url, {
        method: "GET",
        headers: {
          "User-Agent": "WAiNK-SpecFetcher/1.0 (+https://waink.app)",
          Accept: "text/html,application/xhtml+xml",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        return null;
      }
      const html = await response.text();
      return {
        html,
        finalUrl: response.url || url,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function fetchMetadataUncapped(
    identity: NormalizedCarIdentity,
  ): Promise<CarMetadataFetchResult> {
    const makeSlug = slugifyAscii(identity.make);
    const modelCandidates = buildOtoCandidateModelSlugs(identity.model);
    const vehicleType: VehicleType = identity.vehicleType ?? "car";
    const otoSection = vehicleType === "motorcycle" ? "motor-baru" : "mobil-baru";

    let verifiedOtoUrl: string | null = null;
    let rating: CarRating | null = null;
    let features: CarFeatures | null = null;

    if (makeSlug && modelCandidates.length > 0) {
      // 1. Resolve canonical Oto.com model page in PARALLEL across candidate slugs
      const candidatePages = await Promise.all(
        modelCandidates.map(async (candidateSlug) => {
          const modelUrl = `https://www.oto.com/${otoSection}/${makeSlug}/${candidateSlug}`;
          const page = await fetchHtml(modelUrl);
          if (!page) {
            return null;
          }
          const safeUrl = isValidOtoModelPageUrl(
            page.finalUrl,
            makeSlug,
            otoSection,
          );
          if (!safeUrl) {
            return null;
          }
          return { safeUrl, html: page.html };
        }),
      );

      const firstMatch = candidatePages.find((item) => item !== null) ?? null;
      if (firstMatch) {
        verifiedOtoUrl = firstMatch.safeUrl;
        const parsed = parseOtoHtmlMetadata(firstMatch.html);
        rating = parsed.rating;
        features = parsed.features;
      }

      // 2. If features weren't on main page, fetch /spesifikasi (and Carmudi for cars) in parallel
      if (!features) {
        const specUrl = verifiedOtoUrl
          ? `${verifiedOtoUrl}/spesifikasi`
          : `https://www.oto.com/${otoSection}/${makeSlug}/${modelCandidates[0]}/spesifikasi`;

        const secondaryTimeoutMs = Math.min(timeoutMs, 1200);
        const [specPage, carmudiPage] = await Promise.all([
          fetchHtml(specUrl, secondaryTimeoutMs),
          vehicleType === "car"
            ? fetchHtml(
                `https://www.carmudi.co.id/mobil-baru/${makeSlug}/${modelCandidates[0]}/`,
                secondaryTimeoutMs,
              )
            : Promise.resolve(null),
        ]);

        if (specPage) {
          const parsed = parseOtoHtmlMetadata(specPage.html);
          features = parsed.features;
          if (!rating && parsed.rating) {
            rating = parsed.rating;
          }
          if (!verifiedOtoUrl) {
            const safeSpecUrl = isValidOtoModelPageUrl(
              specPage.finalUrl,
              makeSlug,
              otoSection,
            );
            if (safeSpecUrl) {
              verifiedOtoUrl = safeSpecUrl.replace(/\/spesifikasi$/, "");
            }
          }
        }

        if (!features && carmudiPage) {
          features = parseSpecHtmlFeatures(carmudiPage.html);
        }
      }
    }

    // 3. Always keep user on oto.com (internal Oto search fallback, never Google Search)
    if (!verifiedOtoUrl) {
      verifiedOtoUrl = buildOtoSearchFallbackUrl(identity);
    }

    return {
      features,
      rating,
      verifiedOtoUrl,
    };
  }

  async function fetchMetadata(
    identity: NormalizedCarIdentity,
  ): Promise<CarMetadataFetchResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutFallback = new Promise<CarMetadataFetchResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          features: null,
          rating: null,
          verifiedOtoUrl: buildOtoSearchFallbackUrl(identity),
        });
      }, overallTimeoutMs);
    });

    try {
      return await Promise.race([
        fetchMetadataUncapped(identity),
        timeoutFallback,
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  return {
    fetchMetadata,
    async fetchFeatures(
      identity: NormalizedCarIdentity,
    ): Promise<CarFeatures | null> {
      const metadata = await fetchMetadata(identity);
      return metadata.features;
    },
  };
}
