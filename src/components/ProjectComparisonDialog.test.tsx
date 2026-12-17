// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import { PackageReplacementDialog } from "./PackageReplacementDialog";
import { replaceProjectPackage, compareProjectSkill, type ProjectComparison, type ProjectSkill } from "../lib/tauri";
import { ProjectComparisonDialog } from "./ProjectComparisonDialog";

vi.mock("../lib/tauri", () => ({ compareProjectSkill: vi.fn(), replaceProjectPackage: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./SkillSourceDiffViewer", () => ({
  SkillSourceDiffViewer: ({ entries }: { entries: { relative_path: string }[] }) =>
    <div>{entries[0].relative_path}</div>,
}));

const skill = { agent: "codex", agent_display_name: "Codex", center_skill_id: "s", sync_status: "instructions" } as ProjectSkill;
const result: ProjectComparison = {
  snapshot: "a:b", center_only_files: 240, project_only_files: 1,
  project_version: null, center_version: null, references: 8, matched: 8,
  status: "instructions", reason: "instructions", project_files: 11, center_files: 250,
  instruction: "skill-codex.md", instructions_diff: { entries: [], truncated: false },
  diff: { entries: [{
    relative_path: "extra.py", status: "removed", content_kind: "text", original_text: "demo",
    updated_text: null, executable_before: false, executable_after: false,
  }], truncated: false },
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  vi.mocked(compareProjectSkill).mockResolvedValue(result);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function render(variants: ProjectSkill[]) {
  const node = mount(<ProjectComparisonDialog projectId="p" name="Demo" variants={variants}
    initialStatus="instructions" onClose={vi.fn()} />);
  await act(async () => {});
  return node;
}

it("shows identical instructions separately from the full directory diff", async () => {
  const node = await render([skill]);
  expect(node.textContent).toContain("skill-codex.md");
  expect(node.textContent).toContain("comparison.noDiff");
  const all = [...node.querySelectorAll("button")].find(b => b.textContent === "comparison.all")!;
  act(() => all.click());
  expect(node.textContent).toContain("extra.py");
  expect(compareProjectSkill).toHaveBeenCalledTimes(1);
});

it("ignores stale responses after switching agents", async () => {
  let finish!: (data: ProjectComparison) => void;
  vi.mocked(compareProjectSkill).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const node = await render([skill, { ...skill, agent: "other", agent_display_name: "Other", center_skill_id: null }]);
  const select = node.querySelector("select")!;
  act(() => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => finish(result));
  expect(node.textContent).toContain("comparison.unmatched");
  expect(node.textContent).not.toContain("extra.py");
  expect(compareProjectSkill).toHaveBeenCalledTimes(1);
});

it.each([true, false])("requires confirmation for full replacement, toCenter=%s", async toCenter => {
  const onDone = vi.fn().mockResolvedValue(undefined);
  const node = mount(<PackageReplacementDialog projectId="p" variant={skill} toCenter={toCenter}
    onClose={vi.fn()} onDone={onDone} />);
  await act(async () => {});
  expect(node.textContent).toContain("comparison.loss");
  const button = Array.from(node.querySelectorAll("button")).find(b =>
    b.textContent === "comparison.replaceAll"
  );
  expect(node.querySelectorAll("button")).toHaveLength(2);
  expect(onDone).not.toHaveBeenCalled();
  await act(async () => button!.click());
  expect(replaceProjectPackage).toHaveBeenLastCalledWith("p", skill, "a:b", toCenter);
  expect(onDone).toHaveBeenCalledOnce();
});
