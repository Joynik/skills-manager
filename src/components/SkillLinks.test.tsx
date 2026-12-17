// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { searchSkillssh, type ManagedSkill } from "../lib/tauri";
import { fromSource, skillLinks } from "../lib/skillLinks";
import { SkillLinks } from "./SkillLinks";

vi.mock("../lib/tauri", () => ({ searchSkillssh: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const item = { id: "org/tools/original", source: "org/tools", skill_id: "original", name: "Original", installs: 50 };
const skill = { id: "local", name: "Renamed", source_ref: item.id, source_type: "skillssh" } as ManagedSkill;
const stars = (value: number) => ({ ok: true, json: async () => ({ private: false, stargazers_count: value }) });
let root: Root;
const node = document.createElement("div");

function Catalog() {
  const [params] = useSearchParams();
  const rows = fromSource([item, { ...item, source: "org/other" }], params.get("source")!);
  return <>{rows.map(row => row.source).join(",")}</>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stars(12)));
  vi.mocked(searchSkillssh).mockResolvedValue([item]);
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const render = (target = skill) => act(async () => root.render(
  <MemoryRouter><Routes>
    <Route path="/" element={<SkillLinks skill={target} />} />
    <Route path="/install" element={<Catalog />} />
  </Routes></MemoryRouter>
));

it("opens and copies original URLs after a rename and filters to one repository", async () => {
  await render();
  expect(node.textContent).toContain("Renamed");
  const urls = ["https://github.com/org/tools", "https://skills.sh/org/tools/original"];
  const buttons = node.querySelectorAll("button");
  for (const button of buttons) await act(async () => button.click());
  expect(vi.mocked(openUrl).mock.calls.flat()).toEqual(urls);
  expect(vi.mocked(writeText).mock.calls.flat()).toEqual(urls);
  await act(async () => node.querySelector("a")!.click());
  expect(node.textContent).toBe("org/tools");
});

it("keeps both counters outside the open and copy buttons", async () => {
  await render();
  for (const value of ["12", "50"]) {
    const badge = [...node.querySelectorAll("span")].find(el => el.textContent === value)!;
    expect(badge.closest("button, a")).toBeNull();
    expect(badge.previousElementSibling?.querySelector(".lucide-copy")).toBeTruthy();
    await act(async () => badge.click());
  }
  expect(openUrl).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();
});

it("refreshes both metrics on reopen and marks old counts offline", async () => {
  await render();
  expect(node.textContent).toContain("12");
  expect(node.textContent).toContain("50");
  await act(async () => root.render(null));
  vi.mocked(fetch).mockResolvedValueOnce(stars(17) as Response);
  vi.mocked(searchSkillssh).mockResolvedValueOnce([{ ...item, installs: 77 }]);
  await render();
  expect(node.textContent).toContain("17");
  expect(node.textContent).toContain("77");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(searchSkillssh).toHaveBeenCalledTimes(2);
  await act(async () => root.render(null));
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(searchSkillssh).mockRejectedValueOnce(new Error("offline"));
  await render();
  expect(node.textContent).toContain("≈17");
  expect(node.textContent).toContain("≈77");
});

it("recognizes GitHub SSH and site sources and excludes local or unrelated sources", () => {
  const git = { ...skill, source_type: "git", source_ref: "git@github.com:Org/Tools.git", source_subpath: "skills/original" };
  expect(skillLinks(git)).toMatchObject({ source: "org/tools", slug: "original" });
  expect(skillLinks({ ...git, source_ref: "https://gitlab.com/org/tools" })).toBeNull();
  expect(skillLinks({ ...skill, source_type: "local" })).toBeNull();
  expect(skillLinks({ ...skill, source_type: "well-known", source_ref: "https://skills.sh/site/demo.org/docs" }))
    .toMatchObject({ source: "demo.org", slug: "docs", github: false });
});
