export interface RawPriceSample {
  priceIdr: number;
  note?: string;
}

export interface PriceVariant {
  label: string;
  min: number;
  max: number;
}

export interface FilterCashPricingInput {
  fallbackMin: number;
  fallbackMax: number;
  samples: readonly RawPriceSample[];
  variants: readonly PriceVariant[];
}

export interface FilteredCashPricing {
  usedMin: number;
  usedMax: number;
  variants: PriceVariant[];
}

const CREDIT_OR_DP_PATTERN =
  /(?:^|[^a-z])(?:t?dp)(?=\s|\d|$)|\b(total\s*dp|angsuran|cicilan|kredit|tenor|uang\s*muka|paket\s*kredit)\b|\/\s*(?:bln|bulan)\b|\bper\s*bulan\b/i;

const MIN_PLAUSIBLE_CASH_IDR = 15_000_000;
const OUTLIER_MEDIAN_RATIO = 0.5;

function isCreditOrDpText(text: string | undefined): boolean {
  return typeof text === "string" && CREDIT_OR_DP_PATTERN.test(text);
}

function computeMedian(sortedAscending: readonly number[]): number {
  const count = sortedAscending.length;
  if (count === 0) {
    return 0;
  }
  const mid = Math.floor(count / 2);
  const upper = sortedAscending[mid] ?? 0;
  if (count % 2 === 1) {
    return upper;
  }
  const lower = sortedAscending[mid - 1] ?? upper;
  return (lower + upper) / 2;
}

function normalizeRange(a: number, b: number): [number, number] {
  const safeA = Number.isFinite(a) && a > 0 ? Math.round(a) : 0;
  const safeB = Number.isFinite(b) && b > 0 ? Math.round(b) : safeA;
  return safeA <= safeB ? [safeA, safeB] : [safeB, safeA];
}

function sanitizeFallbackRange(
  rawMin: number,
  rawMax: number,
): [number, number] {
  const [min, max] = normalizeRange(rawMin, rawMax);
  if (max < MIN_PLAUSIBLE_CASH_IDR) {
    return [0, 0];
  }
  // Guard against a DP-like fallbackMin when fallbackMax is a realistic cash price
  if (min < MIN_PLAUSIBLE_CASH_IDR || min < max * OUTLIER_MEDIAN_RATIO) {
    return [max, max];
  }
  return [min, max];
}

export function filterCashPricing(
  input: FilterCashPricingInput,
): FilteredCashPricing {
  const nonCreditPrices = input.samples
    .filter(
      (sample) =>
        Number.isFinite(sample.priceIdr) &&
        sample.priceIdr >= MIN_PLAUSIBLE_CASH_IDR &&
        !isCreditOrDpText(sample.note),
    )
    .map((sample) => Math.round(sample.priceIdr))
    .sort((a, b) => a - b);

  const sampleMedian = computeMedian(nonCreditPrices);
  const outlierFloor =
    sampleMedian > 0
      ? Math.max(MIN_PLAUSIBLE_CASH_IDR, sampleMedian * OUTLIER_MEDIAN_RATIO)
      : MIN_PLAUSIBLE_CASH_IDR;

  const cashPrices = nonCreditPrices.filter((price) => price >= outlierFloor);

  const [fallbackMin, fallbackMax] = sanitizeFallbackRange(
    input.fallbackMin,
    input.fallbackMax,
  );

  const usedMin = cashPrices[0] ?? fallbackMin;
  const usedMax = cashPrices[cashPrices.length - 1] ?? fallbackMax;

  const referenceMedian =
    cashPrices.length > 0
      ? computeMedian(cashPrices)
      : (usedMin + usedMax) / 2;
  const variantFloor =
    referenceMedian > 0
      ? Math.max(MIN_PLAUSIBLE_CASH_IDR, referenceMedian * OUTLIER_MEDIAN_RATIO)
      : MIN_PLAUSIBLE_CASH_IDR;

  const variants: PriceVariant[] = [];
  for (const variant of input.variants) {
    const label = variant.label.trim();
    if (!label || isCreditOrDpText(label)) {
      continue;
    }
    const [min, max] = normalizeRange(variant.min, variant.max);
    if (min < variantFloor || max < variantFloor) {
      continue;
    }
    variants.push({ label, min, max });
  }

  return { usedMin, usedMax, variants };
}
