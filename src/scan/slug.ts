import type { VehicleType } from "./schema.js";

export interface RawCarIdentity {
  make: string;
  model: string;
  generation: string;
  yearStart: number;
  yearEnd: number;
  bodyType: string;
  vehicleType?: VehicleType;
  confidence: number;
}

export interface NormalizedCarIdentity {
  slug: string;
  make: string;
  model: string;
  generation: string;
  yearStart: number;
  yearEnd: number;
  yearRange: string;
  bodyType: string;
  vehicleType: VehicleType;
  confidence: number;
}

interface CanonicalCarAlias {
  make: string;
  model: string;
  generation: string;
  genSlug: string;
  yearStart: number;
  yearEnd: number;
  defaultBodyType: string;
  vehicleType?: VehicleType;
  aliases: string[];
}

// Top-20+ popular Indonesian passenger car families to maximize Redis cache hit rate
const INDONESIAN_CAR_ALIASES: readonly CanonicalCarAlias[] = [
  {
    make: "Toyota",
    model: "Avanza",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2012,
    yearEnd: 2021,
    defaultBodyType: "Low MPV",
    aliases: [
      "toyota avanza",
      "toyota grand new avanza",
      "toyota new avanza",
      "toyota avanza veloz",
    ],
  },
  {
    make: "Toyota",
    model: "Avanza",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: ["toyota avanza", "toyota all new avanza"],
  },
  {
    make: "Toyota",
    model: "Veloz",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: ["toyota veloz", "toyota all new veloz", "toyota avanza veloz"],
  },
  {
    make: "Toyota",
    model: "Kijang Innova Reborn",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2015,
    yearEnd: 2022,
    defaultBodyType: "MPV",
    aliases: [
      "toyota innova reborn",
      "toyota kijang innova reborn",
      "toyota kijang innova",
      "toyota innova",
      "toyota innova venturer",
    ],
  },
  {
    make: "Toyota",
    model: "Kijang Innova Zenix",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2023,
    yearEnd: 2026,
    defaultBodyType: "MPV",
    aliases: [
      "toyota innova zenix",
      "toyota kijang innova zenix",
      "toyota innova hybrid",
      "toyota zenix",
    ],
  },
  {
    make: "Toyota",
    model: "Calya",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2016,
    yearEnd: 2026,
    defaultBodyType: "LCGC MPV",
    aliases: ["toyota calya", "toyota new calya"],
  },
  {
    make: "Toyota",
    model: "Agya",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2013,
    yearEnd: 2022,
    defaultBodyType: "LCGC Hatchback",
    aliases: ["toyota agya", "toyota new agya", "toyota agya gr sport"],
  },
  {
    make: "Toyota",
    model: "Agya",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2023,
    yearEnd: 2026,
    defaultBodyType: "Hatchback",
    aliases: ["toyota agya", "toyota all new agya", "toyota agya gr sport"],
  },
  {
    make: "Toyota",
    model: "Rush",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Low SUV",
    aliases: ["toyota rush", "toyota all new rush", "toyota rush gr sport"],
  },
  {
    make: "Toyota",
    model: "Fortuner",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2016,
    yearEnd: 2026,
    defaultBodyType: "SUV",
    aliases: [
      "toyota fortuner",
      "toyota fortuner vrz",
      "toyota fortuner gr sport",
      "toyota all new fortuner",
    ],
  },
  {
    make: "Toyota",
    model: "Raize",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2021,
    yearEnd: 2026,
    defaultBodyType: "Compact SUV",
    aliases: ["toyota raize", "toyota raize gr sport"],
  },
  {
    make: "Honda",
    model: "Brio",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2018,
    yearEnd: 2024,
    defaultBodyType: "City Car",
    aliases: [
      "honda brio",
      "honda all new brio",
      "honda brio satya",
      "honda all new brio satya",
      "honda brio rs",
    ],
  },
  {
    make: "Honda",
    model: "HR-V",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2015,
    yearEnd: 2021,
    defaultBodyType: "Compact SUV",
    aliases: ["honda hr-v", "honda hrv", "honda hr v"],
  },
  {
    make: "Honda",
    model: "HR-V",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Compact SUV",
    aliases: [
      "honda hr-v",
      "honda hrv",
      "honda hr v",
      "honda all new hr-v",
      "honda all new hrv",
      "honda hr-v rs",
    ],
  },
  {
    make: "Honda",
    model: "BR-V",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Low SUV",
    aliases: ["honda br-v", "honda brv", "honda all new br-v", "honda br-v n7x"],
  },
  {
    make: "Honda",
    model: "CR-V",
    generation: "Gen 5",
    genSlug: "gen5",
    yearStart: 2017,
    yearEnd: 2023,
    defaultBodyType: "SUV",
    aliases: ["honda cr-v", "honda crv", "honda cr-v turbo", "honda crv turbo"],
  },
  {
    make: "Honda",
    model: "Jazz",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2014,
    yearEnd: 2021,
    defaultBodyType: "Hatchback",
    aliases: ["honda jazz", "honda jazz gk5", "honda jazz rs"],
  },
  {
    make: "Honda",
    model: "Mobilio",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2014,
    yearEnd: 2023,
    defaultBodyType: "Low MPV",
    aliases: ["honda mobilio", "honda mobilio rs"],
  },
  {
    make: "Mitsubishi",
    model: "Xpander",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2017,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: [
      "mitsubishi xpander",
      "mitsubishi new xpander",
      "mitsubishi xpander ultimate",
    ],
  },
  {
    make: "Mitsubishi",
    model: "Xpander Cross",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2019,
    yearEnd: 2022,
    defaultBodyType: "Low SUV",
    aliases: ["mitsubishi xpander cross", "mitsubishi new xpander cross"],
  },
  {
    make: "Mitsubishi",
    model: "Pajero Sport",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2016,
    yearEnd: 2026,
    defaultBodyType: "SUV",
    aliases: [
      "mitsubishi pajero sport",
      "mitsubishi pajero",
      "mitsubishi pajero sport dakar",
      "mitsubishi new pajero sport",
    ],
  },
  {
    make: "Suzuki",
    model: "Ertiga",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: [
      "suzuki ertiga",
      "suzuki all new ertiga",
      "suzuki ertiga hybrid",
      "suzuki ertiga cruise",
    ],
  },
  {
    make: "Suzuki",
    model: "XL7",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Low SUV",
    aliases: ["suzuki xl7", "suzuki xl7 hybrid", "suzuki xl7 alpha"],
  },
  {
    make: "Daihatsu",
    model: "Sigra",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2016,
    yearEnd: 2026,
    defaultBodyType: "LCGC MPV",
    aliases: ["daihatsu sigra", "daihatsu new sigra"],
  },
  {
    make: "Daihatsu",
    model: "Xenia",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: ["daihatsu xenia", "daihatsu all new xenia"],
  },
  {
    make: "Daihatsu",
    model: "Terios",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Low SUV",
    aliases: ["daihatsu terios", "daihatsu all new terios"],
  },
  {
    make: "Wuling",
    model: "Air ev",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Micro EV",
    aliases: ["wuling air ev", "wuling airev", "wuling air-ev"],
  },
  {
    make: "Hyundai",
    model: "Stargazer",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Low MPV",
    aliases: ["hyundai stargazer", "hyundai stargazer x"],
  },
  {
    make: "Hyundai",
    model: "Creta",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Compact SUV",
    aliases: ["hyundai creta", "hyundai creta prime", "hyundai creta alpha"],
  },
  // Popular Indonesian motorcycles (maximize Redis cache hit rate for 2-wheelers too)
  {
    make: "Honda",
    model: "BeAT",
    generation: "Gen 5",
    genSlug: "gen5",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Matic 110cc",
    vehicleType: "motorcycle",
    aliases: ["honda beat", "honda beat street", "honda all new beat", "honda beat deluxe"],
  },
  {
    make: "Honda",
    model: "Vario 125",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Matic 125cc",
    vehicleType: "motorcycle",
    aliases: ["honda vario 125", "honda new vario 125", "honda vario 125 esp"],
  },
  {
    make: "Honda",
    model: "Vario 160",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Matic 160cc",
    vehicleType: "motorcycle",
    aliases: ["honda vario 160", "honda all new vario 160", "honda vario 160 abs", "honda vario 160 cbs"],
  },
  {
    make: "Honda",
    model: "PCX 160",
    generation: "Gen 3",
    genSlug: "gen3",
    yearStart: 2021,
    yearEnd: 2026,
    defaultBodyType: "Maxi Matic",
    vehicleType: "motorcycle",
    aliases: ["honda pcx 160", "honda pcx", "honda all new pcx 160", "honda pcx 160 abs"],
  },
  {
    make: "Honda",
    model: "ADV 160",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Adventure Matic",
    vehicleType: "motorcycle",
    aliases: ["honda adv 160", "honda adv", "honda new adv 160"],
  },
  {
    make: "Honda",
    model: "Scoopy",
    generation: "Gen 5",
    genSlug: "gen5",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Retro Matic",
    vehicleType: "motorcycle",
    aliases: ["honda scoopy", "honda new scoopy", "honda scoopy stylish", "honda scoopy prestige"],
  },
  {
    make: "Honda",
    model: "Stylo 160",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2024,
    yearEnd: 2026,
    defaultBodyType: "Retro Matic",
    vehicleType: "motorcycle",
    aliases: ["honda stylo 160", "honda stylo", "honda stylo 160 abs"],
  },
  {
    make: "Yamaha",
    model: "NMAX",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Maxi Matic",
    vehicleType: "motorcycle",
    aliases: ["yamaha nmax", "yamaha nmax 155", "yamaha all new nmax", "yamaha nmax turbo", "yamaha nmax neo"],
  },
  {
    make: "Yamaha",
    model: "Aerox 155",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Sport Matic",
    vehicleType: "motorcycle",
    aliases: ["yamaha aerox", "yamaha aerox 155", "yamaha all new aerox 155", "yamaha aerox alpha"],
  },
  {
    make: "Yamaha",
    model: "Fazzio",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2022,
    yearEnd: 2026,
    defaultBodyType: "Retro Matic",
    vehicleType: "motorcycle",
    aliases: ["yamaha fazzio", "yamaha fazzio hybrid", "yamaha fazzio lux", "yamaha fazzio neo"],
  },
  {
    make: "Yamaha",
    model: "Grand Filano",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2023,
    yearEnd: 2026,
    defaultBodyType: "Retro Matic",
    vehicleType: "motorcycle",
    aliases: ["yamaha grand filano", "yamaha filano", "yamaha grand filano hybrid"],
  },
  {
    make: "Yamaha",
    model: "XMAX 250",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2023,
    yearEnd: 2026,
    defaultBodyType: "Maxi Matic 250cc",
    vehicleType: "motorcycle",
    aliases: ["yamaha xmax", "yamaha xmax 250", "yamaha xmax connected", "yamaha xmax tech max"],
  },
  {
    make: "Kawasaki",
    model: "Ninja 250",
    generation: "Gen 2",
    genSlug: "gen2",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Sport Fairing",
    vehicleType: "motorcycle",
    aliases: ["kawasaki ninja 250", "kawasaki ninja 250 fi", "kawasaki new ninja 250"],
  },
  {
    make: "Kawasaki",
    model: "Ninja ZX-25R",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2020,
    yearEnd: 2026,
    defaultBodyType: "Sport 4-Silinder",
    vehicleType: "motorcycle",
    aliases: ["kawasaki zx25r", "kawasaki zx-25r", "kawasaki ninja zx-25r", "kawasaki ninja zx25r"],
  },
  {
    make: "Vespa",
    model: "Sprint 150",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Retro Scooter",
    vehicleType: "motorcycle",
    aliases: ["vespa sprint", "vespa sprint 150", "vespa sprint s", "vespa sprint s 150"],
  },
  {
    make: "Vespa",
    model: "Primavera 150",
    generation: "Gen 1",
    genSlug: "gen1",
    yearStart: 2018,
    yearEnd: 2026,
    defaultBodyType: "Retro Scooter",
    vehicleType: "motorcycle",
    aliases: ["vespa primavera", "vespa primavera 150", "vespa primavera s"],
  },
];

export function slugifyAscii(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeGenerationSlug(rawGen: string): string {
  const cleaned = rawGen.trim().toLowerCase();
  const genNumberMatch =
    /(?:gen(?:eration)?\s*[-#]?\s*(\d+))|(\d+)(?:st|nd|rd|th)\s*gen/.exec(
      cleaned,
    );
  const extracted = genNumberMatch?.[1] ?? genNumberMatch?.[2];
  if (extracted) {
    return `gen${extracted}`;
  }
  const fallback = slugifyAscii(cleaned);
  return fallback.length > 0 ? fallback : "gen1";
}

function normalizeAliasLookupKey(make: string, model: string): string {
  return `${make} ${model}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function clampYears(yearStart: number, yearEnd: number): [number, number] {
  const safeStart = Math.max(1970, Math.min(2030, Math.round(yearStart)));
  const safeEnd = Math.max(1970, Math.min(2030, Math.round(yearEnd)));
  return safeStart <= safeEnd ? [safeStart, safeEnd] : [safeEnd, safeStart];
}

function overlapYears(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  return end >= start ? end - start + 1 : 0;
}

function findMatchingAlias(
  make: string,
  model: string,
  yearStart: number,
  yearEnd: number,
): CanonicalCarAlias | null {
  const lookupKey = normalizeAliasLookupKey(make, model);
  const candidates = INDONESIAN_CAR_ALIASES.filter((entry) =>
    entry.aliases.includes(lookupKey),
  );

  if (candidates.length === 0) {
    return null;
  }

  let best: CanonicalCarAlias | null = null;
  let bestOverlap = 0;

  for (const candidate of candidates) {
    const overlap = overlapYears(
      yearStart,
      yearEnd,
      candidate.yearStart,
      candidate.yearEnd,
    );
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = candidate;
    }
  }

  return best;
}

export function normalizeCarIdentity(
  raw: RawCarIdentity,
): NormalizedCarIdentity {
  const [yearStart, yearEnd] = clampYears(raw.yearStart, raw.yearEnd);
  const confidence = Math.max(0, Math.min(1, Number(raw.confidence.toFixed(2))));

  const matchedAlias = findMatchingAlias(raw.make, raw.model, yearStart, yearEnd);
  if (matchedAlias) {
    const vehicleType: VehicleType =
      raw.vehicleType ?? matchedAlias.vehicleType ?? "car";
    const slug = `${slugifyAscii(matchedAlias.make)}-${slugifyAscii(matchedAlias.model)}-${matchedAlias.genSlug}-${matchedAlias.yearStart}-${matchedAlias.yearEnd}`;
    return {
      slug,
      make: matchedAlias.make,
      model: matchedAlias.model,
      generation: matchedAlias.generation,
      yearStart: matchedAlias.yearStart,
      yearEnd: matchedAlias.yearEnd,
      yearRange: `${matchedAlias.yearStart}-${matchedAlias.yearEnd}`,
      bodyType: raw.bodyType.trim() || matchedAlias.defaultBodyType,
      vehicleType,
      confidence,
    };
  }

  const make = raw.make.trim();
  const model = raw.model.trim();
  const generation = raw.generation.trim() || "Gen 1";
  const genSlug = normalizeGenerationSlug(generation);
  const slug = `${slugifyAscii(make)}-${slugifyAscii(model)}-${genSlug}-${yearStart}-${yearEnd}`;
  const vehicleType: VehicleType = raw.vehicleType ?? "car";

  return {
    slug,
    make,
    model,
    generation,
    yearStart,
    yearEnd,
    yearRange: `${yearStart}-${yearEnd}`,
    bodyType: raw.bodyType.trim() || (vehicleType === "motorcycle" ? "Motor" : "Mobil"),
    vehicleType,
    confidence,
  };
}
