// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { getSettings } from "../lib/tauri";
import en from "./en.json";
import ru from "./ru.json";

vi.mock("../lib/tauri", () => ({ getSettings: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  vi.resetModules();
});

it("detects Russian on first launch and updates the document language", async () => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["ru-RU", "en"]);
  vi.mocked(getSettings).mockResolvedValue(null);
  const { default: i18n, i18nReady } = await import("./index");
  await i18nReady;
  expect(i18n.t("sidebar.settings")).toBe("Настройки");
  expect(document.documentElement.lang).toBe("ru");
  await i18n.changeLanguage("en");
  expect(document.documentElement.lang).toBe("en");
});

it("keeps saved Russian even on an English system", async () => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US"]);
  vi.mocked(getSettings).mockResolvedValue("ru");
  const { default: i18n, i18nReady } = await import("./index");
  await i18nReady;
  expect(i18n.language).toBe("ru");
});

it("has Russian translations with all the original placeholders", () => {
  const shape = (value: unknown): unknown => {
    if (typeof value === "string") {
      expect(value.trim()).not.toBe("");
      return (value.match(/{{[^}]+}}/g) ?? []).sort();
    }
    return Object.fromEntries(Object.entries(value as object).map(([key, child]) => [key, shape(child)]));
  };
  expect(shape(ru)).toEqual(shape(en));
});
