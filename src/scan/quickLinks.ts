import type { QuickLinks, VehicleType } from "./schema.js";
import { slugifyAscii, type NormalizedCarIdentity } from "./slug.js";

const SAFE_OTO_PREFIXES = [
  "https://www.oto.com/",
  "https://oto.com/",
] as const;

export function isSafeOtoQuickLink(
  url: string | null | undefined,
): url is string {
  if (!url || typeof url !== "string") {
    return false;
  }
  if (url.startsWith("https://www.oto.com/mobil-bekas?q=")) {
    return false;
  }
  return SAFE_OTO_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function buildOtoSearchFallbackUrl(
  identity: Pick<NormalizedCarIdentity, "make" | "model">,
): string {
  const query = encodeURIComponent(`${identity.make} ${identity.model}`.trim());
  return `https://www.oto.com/search?q=${query}`;
}

export function buildDefaultOtoSpecsUrl(
  identity: Pick<NormalizedCarIdentity, "make" | "model"> & {
    vehicleType?: VehicleType;
  },
): string {
  const makeSlug = slugifyAscii(identity.make);
  const modelSlug = slugifyAscii(identity.model);
  const section =
    identity.vehicleType === "motorcycle" ? "motor-baru" : "mobil-baru";
  if (makeSlug && modelSlug) {
    return `https://www.oto.com/${section}/${makeSlug}/${modelSlug}`;
  }
  return buildOtoSearchFallbackUrl(identity);
}

export function buildMarketplaceQuickLinks(
  identity: Pick<
    NormalizedCarIdentity,
    "make" | "model" | "yearStart" | "yearEnd"
  > & { vehicleType?: VehicleType },
  verifiedOtoUrl?: string | null,
): QuickLinks {
  const yearMid = Math.round((identity.yearStart + identity.yearEnd) / 2);
  const query = `${identity.make} ${identity.model} ${yearMid}`.trim();
  const encodedQuery = encodeURIComponent(query);
  const olxSlug = slugifyAscii(query);
  const otoUrl = isSafeOtoQuickLink(verifiedOtoUrl)
    ? verifiedOtoUrl
    : buildDefaultOtoSpecsUrl(identity);
  const isMotorcycle = identity.vehicleType === "motorcycle";

  return {
    fbMarketplace: `https://www.facebook.com/marketplace/jakarta/search/?query=${encodedQuery}`,
    olx: `https://www.olx.co.id/items/q-${encodeURIComponent(olxSlug)}`,
    ...(isMotorcycle
      ? {}
      : {
          mobil123: `https://www.mobil123.com/mobil-dijual/indonesia?keyword=${encodedQuery}`,
        }),
    oto: otoUrl,
  };
}
