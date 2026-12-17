// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill } from "../lib/tauri";
import { MySkills } from "./MySkills";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openDetail: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../components/SkillDetailPanel", () => ({ SkillDetailPanel: () => null }));
vi.mock("../context/AppContext", () => ({ useApp: () => app, useOptionalApp: () => app }));

const skills: ManagedSkill[] = ["alpha", "beta"].map((id) => ({
  id, name: id, description: id, source_type: "git", source_ref: "https://example.com/skills",
  source_ref_resolved: null, source_subpath: null, source_branch: null,
  source_revision: null, remote_revision: null, update_status: "update_available",
  last_checked_at: null, last_check_error: null, central_path: `/fixture/${id}`,
  enabled: true, created_at: 0, updated_at: 0, status: "ok", targets: [],
  preset_ids: ["preset"], tags: [], note: "",
}));
const app = {
  viewedPreset: { id: "preset", name: "Test" }, activePreset: { id: "preset" },
  managedSkills: skills, tools: [], projects: [], detailSkillId: null,
  openSkillDetailById: mocks.openDetail, closeSkillDetail: vi.fn(),
  refreshSkillTargets: vi.fn(), refreshPresets: vi.fn(), refreshManagedSkills: vi.fn(), refreshTools: vi.fn(), refreshProjects: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_settings" || cmd === "git_backup_status") return null;
    return [];
  });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

async function render(mode: "grid" | "list") {
  localStorage.setItem("skills-manager.skillViewMode", mode);
  const node = mount(<MySkills />);
  await act(async () => {});
  return node;
}

function click(element: HTMLElement) { act(() => element.click()); }
async function key(element: HTMLElement, code: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: code === "Space" ? " " : code, code, bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

describe.each(["grid", "list"] as const)("MySkills %s accessibility", (mode) => {
  it("keeps update and more buttons outside the sortable button role", async () => {
    const node = await render(mode);
    const handles = node.querySelectorAll<HTMLElement>('[title="mySkills.dragToReorder"]');
    expect(handles).toHaveLength(2);
    for (const handle of handles) {
      expect(handle.getAttribute("role")).toBe("button");
      expect(handle.tabIndex).toBe(0);
      expect(handle.getAttribute("aria-describedby")).toBeTruthy();
    }
    const more = node.querySelector<HTMLElement>('[aria-label="mySkills.moreActions"]')!;
    const card = more.closest(".app-panel")!;
    expect(card.querySelectorAll("button").length).toBeGreaterThanOrEqual(3);
    for (const button of card.querySelectorAll("button")) {
      expect(button.parentElement?.closest('[role="button"]')).toBeNull();
    }
    click(handles[0]);
    expect(mocks.openDetail).not.toHaveBeenCalled();
  });

  it("does not send writes or remove a skill when deletion is declined", async () => {
    const node = await render(mode);
    click(node.querySelector<HTMLElement>('[aria-label="mySkills.moreActions"]')!);
    click(Array.from(node.querySelectorAll("button")).find((b) => b.textContent === "common.delete")!);
    expect(node.textContent).toContain("mySkills.deleteConfirm");
    mocks.invoke.mockClear();
    click(Array.from(node.querySelectorAll("button")).find((b) => b.textContent === "common.cancel")!);
    await act(async () => {});
    expect(node.textContent).not.toContain("mySkills.deleteConfirm");
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(node.querySelectorAll('[aria-label="mySkills.moreActions"]')).toHaveLength(2);
    expect(mocks.openDetail).not.toHaveBeenCalled();
  });

  it("sorts with Space, ArrowDown, Space from the focused handle", async () => {
    const node = await render(mode);
    const handles = node.querySelectorAll<HTMLElement>('[title="mySkills.dragToReorder"]');
    const wrappers = Array.from(handles, (h) => h.closest(".app-panel")!.parentElement!);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const index = wrappers.indexOf(this);
      return { x: 0, y: Math.max(index, 0) * 100, top: Math.max(index, 0) * 100,
        left: 0, right: 200, bottom: (Math.max(index, 0) + 1) * 100, width: 200, height: 100,
        toJSON: () => ({}) };
    });
    handles[0].focus();
    await key(handles[0], "Space");
    expect(handles[0].getAttribute("aria-pressed")).toBe("true");
    await key(handles[0], "ArrowDown");
    await key(handles[0], "Space");
    expect(mocks.invoke).toHaveBeenCalledWith("reorder_preset_skills", { presetId: "preset", skillIds: ["beta", "alpha"] });
    expect(mocks.openDetail).not.toHaveBeenCalled();
  });
});

it.each(["list", "grid"] as const)("keeps the %s position when toggling an agent", async mode => {
  const original = app.tools;
  const previousSkills = app.managedSkills;
  if (mode === "grid") {
    app.managedSkills = skills.map(skill => ({ ...skill, targets: [{
      id: "target", skill_id: skill.id, tool: "pi", target_path: "/fixture/pi",
      mode: "copy", status: "ok", synced_at: null,
    }] }));
  }
  Object.assign(app, { tools: [{ key: "pi", installed: true, enabled: true, display_name: "Pi" }] });
  try {
    const node = await render(mode);
    node.setAttribute("data-page-scroll", "");
    node.scrollTop = 820;
    const button = node.querySelector<HTMLButtonElement>('button[title^="Pi"]')!;
    app.refreshSkillTargets.mockImplementationOnce(() => { node.scrollTop = 0; });
    await act(async () => button.click());
    expect(mocks.invoke).toHaveBeenCalledWith(
      mode === "grid" ? "unsync_skill_from_tool" : "sync_skill_to_tool",
      { skillId: "alpha", tool: "pi" }
    );
    expect(app.refreshSkillTargets).toHaveBeenCalledWith("alpha");
    expect(app.refreshManagedSkills).not.toHaveBeenCalled();
    expect(node.scrollTop).toBe(820);
    expect(button.isConnected).toBe(true);
    mocks.invoke.mockRejectedValueOnce(new Error("sync failed"));
    await act(async () => button.click());
    expect(app.refreshSkillTargets).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(false);
    expect(node.scrollTop).toBe(820);
  } finally {
    app.tools = original;
    app.managedSkills = previousSkills;
  }
});
