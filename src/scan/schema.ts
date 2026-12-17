import { z } from "zod";

export const VehicleTypeSchema = z.enum(["car", "motorcycle"]);
export type VehicleType = z.infer<typeof VehicleTypeSchema>;

export const FeatureStatusSchema = z.enum([
  "standard",
  "trim_only",
  "unavailable",
]);
export type FeatureStatus = z.infer<typeof FeatureStatusSchema>;

export const FeatureItemSchema = z.object({
  name: z.string().min(1),
  status: FeatureStatusSchema,
});
export type FeatureItem = z.infer<typeof FeatureItemSchema>;

export const CarFeaturesSchema = z.object({
  safety: z.array(FeatureItemSchema),
  comfort: z.array(FeatureItemSchema),
  infotainment: z.array(FeatureItemSchema),
});
export type CarFeatures = z.infer<typeof CarFeaturesSchema>;

export const PriceVariantSchema = z.object({
  label: z.string().min(1),
  min: z.number().int().nonnegative(),
  max: z.number().int().nonnegative(),
});

export const CarIdentitySchema = z.object({
  make: z.string().min(1),
  model: z.string().min(1),
  generation: z.string().min(1),
  yearRange: z.string().min(1),
  bodyType: z.string().min(1),
  vehicleType: VehicleTypeSchema.optional().default("car"),
  confidence: z.number().min(0).max(1),
});
export type CarIdentity = z.infer<typeof CarIdentitySchema>;

export const PricingIdrSchema = z.object({
  usedMin: z.number().int().nonnegative(),
  usedMax: z.number().int().nonnegative(),
  variants: z.array(PriceVariantSchema),
  launchNewRange: z.string().min(1),
  stillSoldNew: z.boolean(),
  currentNewOtr: z.string().min(1).nullable(),
});
export type PricingIdr = z.infer<typeof PricingIdrSchema>;

export const CarSpecsSchema = z.object({
  engine: z.string().min(1),
  transmission: z.string().min(1),
  seats: z.number().int().positive(),
  fuelEconomy: z.string().min(1),
});
export type CarSpecs = z.infer<typeof CarSpecsSchema>;

export const QuickLinksSchema = z.object({
  fbMarketplace: z.string().url(),
  olx: z.string().url(),
  mobil123: z.string().url().optional(),
  oto: z.string().url(),
});
export type QuickLinks = z.infer<typeof QuickLinksSchema>;

export const CarRatingSchema = z.object({
  score: z.number().min(1).max(5),
  reviewCount: z.number().int().nonnegative().nullable(),
  source: z.enum(["oto", "ai"]),
  sourceLabel: z.string().min(1).max(60),
});
export type CarRating = z.infer<typeof CarRatingSchema>;

export const OwnershipCostSchema = z.object({
  taxAnnualIdr: z.string().min(1).max(80),
  serviceAnnualIdr: z.string().min(1).max(80),
  fuelMonthlyIdr: z.string().min(1).max(80),
  notes: z.string().max(180).nullable().optional(),
});
export type OwnershipCost = z.infer<typeof OwnershipCostSchema>;

export const CarProfileDataSchema = z.object({
  slug: z.string().min(1),
  identity: CarIdentitySchema,
  pricingIdr: PricingIdrSchema,
  specs: CarSpecsSchema,
  features: CarFeaturesSchema,
  rating: CarRatingSchema.optional(),
  ownershipCost: OwnershipCostSchema.optional(),
  pros: z.array(z.string().min(1)).max(4),
  cons: z.array(z.string().min(1)).max(4),
  quickLinks: QuickLinksSchema,
  updatedAt: z.string().datetime(),
});
export type CarProfileData = z.infer<typeof CarProfileDataSchema>;

export const QuotaFieldsSchema = z.object({
  quotaRemaining: z.number().int().nonnegative(),
  dailyLimit: z.number().int().positive(),
  resetAt: z.string().min(1),
});

export const ScanFoundResponseSchema = CarProfileDataSchema.extend({
  status: z.literal("FOUND"),
  source: z.enum(["cache", "fresh"]),
  refreshCooldownSeconds: z.number().int().positive().optional(),
}).merge(QuotaFieldsSchema);
export type ScanFoundResponse = z.infer<typeof ScanFoundResponseSchema>;

export const ScanIdentifiedResponseSchema = z
  .object({
    status: z.literal("IDENTIFIED"),
    slug: z.string().min(1),
    identity: CarIdentitySchema,
  })
  .merge(QuotaFieldsSchema);
export type ScanIdentifiedResponse = z.infer<
  typeof ScanIdentifiedResponseSchema
>;

export const ScanUnknownResponseSchema = z
  .object({
    status: z.literal("UNKNOWN"),
    reason: z.enum(["not_a_car", "low_confidence"]),
    confidence: z.number().min(0).max(1),
  })
  .merge(QuotaFieldsSchema);
export type ScanUnknownResponse = z.infer<typeof ScanUnknownResponseSchema>;

export const ScanResponseSchema = z.discriminatedUnion("status", [
  ScanFoundResponseSchema,
  ScanUnknownResponseSchema,
]);
export type ScanResponse = z.infer<typeof ScanResponseSchema>;

export const ScanIdentifyResponseSchema = z.discriminatedUnion("status", [
  ScanFoundResponseSchema,
  ScanIdentifiedResponseSchema,
  ScanUnknownResponseSchema,
]);
export type ScanIdentifyResponse = z.infer<typeof ScanIdentifyResponseSchema>;
