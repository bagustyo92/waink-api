import type { QuickLinks } from "./schema.js";
import { slugifyAscii, type NormalizedCarIdentity } from "./slug.js";

const SAFE_OTO_PREFIXES = [
  "https://www.oto.com/",
  "https://oto.com/",
  "https://www.google.com/search?",
] as const;

export function isSafeOtoQuickLink(url: string | null | undefined): url is string {
  if (!url || typeof url !== "string") {
    return false;
  }
  return SAFE_OTO_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function buildDefaultOtoSpecsUrl(
  identity: Pick<NormalizedCarIdentity, "make" | "model">,
): string {
  const makeSlug = slugifyAscii(identity.make);
  const modelSlug = slugifyAscii(identity.model);
  if (makeSlug && modelSlug) {
    return `https://www.oto.com/mobil-baru/${makeSlug}/${modelSlug}`;
  }
  const fallbackQuery = encodeURIComponent(
    `site:oto.com ${identity.make} ${identity.model} spesifikasi review`.trim(),
  );
  return `https://www.google.com/search?q=${fallbackQuery}`;
}

export function buildMarketplaceQuickLinks(
  identity: Pick<
    NormalizedCarIdentity,
    "make" | "model" | "yearStart" | "yearEnd"
  >,
  verifiedOtoUrl?: string | null,
): QuickLinks {
  const yearMid = Math.round((identity.yearStart + identity.yearEnd) / 2);
  const query = `${identity.make} ${identity.model} ${yearMid}`.trim();
  const encodedQuery = encodeURIComponent(query);
  const olxSlug = slugifyAscii(query);
  const otoUrl = isSafeOtoQuickLink(verifiedOtoUrl)
    ? verifiedOtoUrl
    : buildDefaultOtoSpecsUrl(identity);

  return {
    fbMarketplace: `https://www.facebook.com/marketplace/jakarta/search/?query=${encodedQuery}`,
    olx: `https://www.olx.co.id/items/q-${encodeURIComponent(olxSlug)}`,
    mobil123: `https://www.mobil123.com/mobil-dijual/indonesia?keyword=${encodedQuery}`,
    oto: otoUrl,
  };
}
