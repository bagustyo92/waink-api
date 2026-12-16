import { describe, expect, it } from "vitest";
import { parseSpecHtmlFeatures } from "../src/adapters/specFetcher.js";
import { filterCashPricing } from "../src/scan/priceFilter.js";
import { normalizeCarIdentity } from "../src/scan/slug.js";

describe("waink-api domain seams", () => {
  describe("canonical slug normalization & top-20 Indonesian alias map", () => {
    it("normalizes arbitrary make/model/gen/years into ASCII make-model-gen-yearStart-yearEnd slug", () => {
      const normalized = normalizeCarIdentity({
        make: "Mazda",
        model: "CX-5 Elite",
        generation: "Gen 2",
        yearStart: 2017,
        yearEnd: 2022,
        bodyType: "SUV",
        confidence: 0.88,
      });

      expect(normalized.slug).toBe("mazda-cx-5-elite-gen2-2017-2022");
      expect(normalized.yearRange).toBe("2017-2022");
      expect(normalized.make).toBe("Mazda");
      expect(normalized.model).toBe("CX-5 Elite");
      expect(normalized.generation).toBe("Gen 2");
    });

    it("maps popular Indonesian car aliases to a single canonical slug", () => {
      const rebornFromColloquial = normalizeCarIdentity({
        make: "Toyota",
        model: "Innova Reborn",
        generation: "2nd Gen",
        yearStart: 2016,
        yearEnd: 2021,
        bodyType: "MPV",
        confidence: 0.91,
      });

      const rebornFromFormal = normalizeCarIdentity({
        make: "TOYOTA",
        model: "Kijang Innova",
        generation: "AN140",
        yearStart: 2015,
        yearEnd: 2022,
        bodyType: "MPV",
        confidence: 0.93,
      });

      expect(rebornFromColloquial.slug).toBe(
        "toyota-kijang-innova-reborn-gen2-2015-2022",
      );
      expect(rebornFromFormal.slug).toBe(rebornFromColloquial.slug);
      expect(rebornFromColloquial.make).toBe("Toyota");
      expect(rebornFromColloquial.model).toBe("Kijang Innova Reborn");
      expect(rebornFromColloquial.yearRange).toBe("2015-2022");
    });

    it("normalizes Xpander Cross and Brio Satya variants consistently", () => {
      const xpanderCross = normalizeCarIdentity({
        make: "Mitsubishi",
        model: "Xpander Cross",
        generation: "Gen 1",
        yearStart: 2020,
        yearEnd: 2022,
        bodyType: "Low SUV",
        confidence: 0.92,
      });

      const brio = normalizeCarIdentity({
        make: "Honda",
        model: "All New Brio Satya",
        generation: "Gen 2",
        yearStart: 2019,
        yearEnd: 2023,
        bodyType: "City Car",
        confidence: 0.89,
      });

      expect(xpanderCross.slug).toBe("mitsubishi-xpander-cross-gen1-2019-2022");
      expect(brio.slug).toBe("honda-brio-gen2-2018-2024");
    });
  });

  describe("cash-only pricing & DP/outlier filter", () => {
    it("discards DP, TDP, angsuran, and credit listings before computing used price range", () => {
      const result = filterCashPricing({
        fallbackMin: 195_000_000,
        fallbackMax: 245_000_000,
        samples: [
          { priceIdr: 25_000_000, note: "TDP Rp 25jt angsuran 4.8jt/bln" },
          { priceIdr: 45_000_000, note: "DP ringan promo kredit" },
          { priceIdr: 5_200_000, note: "Cicilan per bulan tenor 5 tahun" },
          { priceIdr: 198_000_000, note: "Cash Rp 198jt MT 2020" },
          { priceIdr: 218_000_000, note: "Tunai Rp 218jt AT 2021" },
          { priceIdr: 242_000_000, note: "Cash Rp 242jt AT Premium 2022" },
        ],
        variants: [
          { label: "DP Paket Kredit", min: 25_000_000, max: 40_000_000 },
          { label: "MT (2019-2021)", min: 195_000_000, max: 218_000_000 },
          { label: "AT Premium", min: 215_000_000, max: 245_000_000 },
        ],
      });

      expect(result.usedMin).toBe(198_000_000);
      expect(result.usedMax).toBe(242_000_000);
      expect(result.variants).toEqual([
        { label: "MT (2019-2021)", min: 195_000_000, max: 218_000_000 },
        { label: "AT Premium", min: 215_000_000, max: 245_000_000 },
      ]);
    });

    it("rejects unlabeled low outliers below 50% of the median cash price", () => {
      const result = filterCashPricing({
        fallbackMin: 180_000_000,
        fallbackMax: 230_000_000,
        samples: [
          // Unlabeled DP disguised as a normal listing (< 50% of median ~210jt)
          { priceIdr: 65_000_000, note: "Xpander Cross 2020 mulus" },
          { priceIdr: 195_000_000, note: "Xpander Cross 2019" },
          { priceIdr: 210_000_000, note: "Xpander Cross 2020" },
          { priceIdr: 220_000_000, note: "Xpander Cross 2021" },
          { priceIdr: 238_000_000, note: "Xpander Cross 2022" },
        ],
        variants: [
          { label: "Unlabeled Outlier Trim", min: 65_000_000, max: 90_000_000 },
          { label: "AT", min: 210_000_000, max: 238_000_000 },
        ],
      });

      expect(result.usedMin).toBe(195_000_000);
      expect(result.usedMax).toBe(238_000_000);
      expect(result.variants).toEqual([
        { label: "AT", min: 210_000_000, max: 238_000_000 },
      ]);
    });

    it("falls back safely to validated fallback range when all samples are filtered out", () => {
      const result = filterCashPricing({
        fallbackMin: 240_000_000,
        fallbackMax: 195_000_000, // reversed inputs should be normalized
        samples: [{ priceIdr: 30_000_000, note: "DP 30jt" }],
        variants: [],
      });

      expect(result.usedMin).toBe(195_000_000);
      expect(result.usedMax).toBe(240_000_000);
    });

    it("catches concatenated DP25jt/TDP30jt labels and guards DP-like fallbackMin values", () => {
      const result = filterCashPricing({
        fallbackMin: 35_000_000, // DP-like (< 50% of 220jt)
        fallbackMax: 220_000_000,
        samples: [
          { priceIdr: 25_000_000, note: "Promo DP25jt proses cepat" },
          { priceIdr: 30_000_000, note: "TDP30jt bawa pulang unit" },
        ],
        variants: [],
      });

      expect(result.usedMin).toBe(220_000_000);
      expect(result.usedMax).toBe(220_000_000);
    });
  });

  describe("lightweight cheerio HTML/JSON-LD spec parser", () => {
    it("extracts grouped safety, comfort, and infotainment features from Oto/Carmudi HTML & JSON-LD", () => {
      const sampleHtml = `
        <html>
          <head>
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "Car",
                "name": "Mitsubishi Xpander Cross",
                "additionalProperty": [
                  { "name": "Airbag", "value": "Ya" },
                  { "name": "Apple CarPlay / Android Auto", "value": "Standard" },
                  { "name": "Power Backdoor", "value": "Tidak" }
                ]
              }
            </script>
          </head>
          <body>
            <table class="spec-table">
              <tr><th>Keyless Entry & Push Start</th><td>Ya</td></tr>
              <tr><th>Cruise Control</th><td>Ya</td></tr>
              <tr><th>Sunroof / Panoramic</th><td>Varian Tertentu</td></tr>
              <tr><th>ABS / EBD / VSC / HSA</th><td>Standard</td></tr>
              <tr><th>ADAS / 360 Camera</th><td>Tidak Ada</td></tr>
              <tr><th>Full LED Headlamp</th><td>Ya</td></tr>
            </table>
          </body>
        </html>
      `;

      const parsed = parseSpecHtmlFeatures(sampleHtml);

      expect(parsed).not.toBeNull();
      expect(parsed?.safety).toEqual(
        expect.arrayContaining([
          { name: "Airbags", status: "standard" },
          { name: "ABS / EBD / VSC / HSA", status: "standard" },
          { name: "ADAS / 360 Camera", status: "unavailable" },
        ]),
      );
      expect(parsed?.comfort).toEqual(
        expect.arrayContaining([
          { name: "Keyless + Push Start", status: "standard" },
          { name: "Cruise Control", status: "standard" },
          { name: "Sunroof / Panoramic", status: "trim_only" },
          { name: "Power Backdoor", status: "unavailable" },
        ]),
      );
      expect(parsed?.infotainment).toEqual(
        expect.arrayContaining([
          { name: "Apple CarPlay / Android Auto", status: "standard" },
          { name: "Full LED Headlamp", status: "standard" },
        ]),
      );
    });

    it("does not downgrade an already-standard feature when a sibling sub-row is unavailable", () => {
      const html = `
        <table>
          <tr><th>ABS / EBD</th><td>Ya</td></tr>
          <tr><th>Hill Start Assist (HSA)</th><td>Tidak</td></tr>
        </table>
      `;
      const parsed = parseSpecHtmlFeatures(html);
      expect(parsed?.safety).toEqual([
        { name: "ABS / EBD / VSC / HSA", status: "standard" },
      ]);
    });

    it("returns null gracefully when HTML is malformed or has no recognizable spec rows", () => {
      expect(parseSpecHtmlFeatures("<html><body><p>Blocked</p></body></html>")).toBeNull();
      expect(
        parseSpecHtmlFeatures('<script type="application/ld+json">{bad json</script>'),
      ).toBeNull();
    });
  });
});
