import { describe, expect, it } from "vitest";
import { t, TRANSLATIONS } from "../i18n";

describe("Phase 4 Localization & Settings", () => {
  it("keeps complete non-empty English and Hindi key parity", () => {
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    const hiKeys = Object.keys(TRANSLATIONS.hi).sort();
    expect(hiKeys).toEqual(enKeys);

    for (const k of enKeys) {
      const key = k as keyof typeof TRANSLATIONS.en;
      expect(t("en", key).length).toBeGreaterThan(0);
      expect(t("hi", key).length).toBeGreaterThan(0);
    }
    expect(t("hi", "exportVideo")).toBe("एक्सपोर्ट");
    expect(t("hi", "settings")).toBe("सेटिंग्स");
  });
});
