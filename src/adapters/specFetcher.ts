import * as cheerio from "cheerio";
import type { SpecFetcher } from "../ports.js";
import type {
  CarFeatures,
  FeatureItem,
  FeatureStatus,
} from "../scan/schema.js";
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

const FEATURE_MATCHERS: readonly FeatureMatcher[] = [
  // Safety & ADAS
  { group: "safety", canonicalName: "Airbags", pattern: /\bair\s*bags?\b/i },
  {
    group: "safety",
    canonicalName: "ABS / EBD / VSC / HSA",
    pattern: /\b(abs|ebd|vsc|esc|asc|hsa|hill\s*start|stability\s*control)\b/i,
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
    pattern: /\b(keyless|smart\s*entry|push\s*start|start\s*stop\s*button)\b/i,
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
    canonicalName: "Wireless Charger",
    pattern: /\b(wireless\s*charg)/i,
  },
  // Infotainment & Lighting
  {
    group: "infotainment",
    canonicalName: "Apple CarPlay / Android Auto",
    pattern: /\b(carplay|android\s*auto)\b/i,
  },
  {
    group: "infotainment",
    canonicalName: "Touchscreen Head Unit",
    pattern: /\b(head\s*unit|layar\s*sentuh|touchscreen)\b/i,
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

function extractJsonLdPairs($: cheerio.CheerioAPI): RawSpecPair[] {
  const pairs: RawSpecPair[] = [];

  $('script[type="application/ld+json"]').each((_index, element) => {
    const raw = $(element).text().trim();
    if (!raw) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const objects = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of objects) {
        if (!obj || typeof obj !== "object") {
          continue;
        }
        const record = obj as Record<string, unknown>;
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
    } catch {
      // Ignore invalid JSON-LD blocks gracefully
    }
  });

  return pairs;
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

export function parseSpecHtmlFeatures(html: string): CarFeatures | null {
  if (!html || html.trim().length === 0) {
    return null;
  }

  const $ = cheerio.load(html);
  const pairs = [...extractJsonLdPairs($), ...extractTablePairs($)];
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

export function createLightSpecFetcher(options?: {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): SpecFetcher {
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 3500;

  return {
    async fetchFeatures(
      identity: NormalizedCarIdentity,
    ): Promise<CarFeatures | null> {
      const makeSlug = slugifyAscii(identity.make);
      const modelSlug = slugifyAscii(identity.model);
      const candidateUrls = [
        `https://www.oto.com/mobil-baru/${makeSlug}/${modelSlug}/spesifikasi`,
        `https://www.carmudi.co.id/mobil-baru/${makeSlug}/${modelSlug}/`,
      ];

      for (const url of candidateUrls) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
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
            continue;
          }
          const html = await response.text();
          const parsed = parseSpecHtmlFeatures(html);
          if (parsed) {
            return parsed;
          }
        } catch {
          // Automatic fallback to Gemini Search Grounding on timeout or network error
        } finally {
          clearTimeout(timeoutId);
        }
      }

      return null;
    },
  };
}
