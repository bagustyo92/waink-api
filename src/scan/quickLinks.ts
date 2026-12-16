import type { QuickLinks } from "./schema.js";
import { slugifyAscii, type NormalizedCarIdentity } from "./slug.js";

export function buildMarketplaceQuickLinks(
  identity: Pick<
    NormalizedCarIdentity,
    "make" | "model" | "yearStart" | "yearEnd"
  >,
): QuickLinks {
  const yearMid = Math.round((identity.yearStart + identity.yearEnd) / 2);
  const query = `${identity.make} ${identity.model} ${yearMid}`.trim();
  const encodedQuery = encodeURIComponent(query);
  const olxSlug = slugifyAscii(query);

  return {
    fbMarketplace: `https://www.facebook.com/marketplace/jakarta/search/?query=${encodedQuery}`,
    olx: `https://www.olx.co.id/items/q-${encodeURIComponent(olxSlug)}`,
    mobil123: `https://www.mobil123.com/mobil-dijual/indonesia?keyword=${encodedQuery}`,
    oto: `https://www.oto.com/mobil-bekas?q=${encodedQuery}`,
  };
}
