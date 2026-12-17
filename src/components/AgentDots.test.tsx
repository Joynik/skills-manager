// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, mount } from "../test-utils/mount";
import type { ManagedSkill, ToolInfo } from "../lib/tauri";
import { ProjectAgentDots } from "./ProjectAgentDots";
import { SyncDots } from "./SyncDots";
import { AgentIconPicker } from "./AgentIconPicker";

const tool = {
  key: "agents", display_name: "Agents", installed: true, enabled: true, is_custom: true,
  icon: null,
} as ToolInfo;
vi.mock("../context/AppContext", () => ({ useOptionalApp: () => ({ tools: [tool] }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

it("offers both bundled custom icons", () => {
  const picker = mount(<AgentIconPicker value={null} onChange={vi.fn()} />);
  expect(picker.querySelector('[title="BB"] img')?.getAttribute("src")).toBe("/agent-icons/bb_desktop.png");
  expect(picker.querySelector('[title="Agents"] img')?.getAttribute("src")).toBe("/agent-icons/global_agents.svg");
});

it.each([
  ["qwen_code", "qwen_code.png"],
  ["bb_desktop", "bb_desktop.png"],
  ["global_agents", "global_agents.svg"],
  [null, null],
])("renders %s in the library and project, initials only without an icon", (icon, file) => {
  tool.icon = icon;
  const node = mount(<>
    <SyncDots tools={[tool]} skill={{ targets: [] } as unknown as ManagedSkill} />
    <ProjectAgentDots targets={[tool]} assignedAgents={[tool.key]} />
  </>);
  const images = Array.from(node.querySelectorAll("img"), img => img.getAttribute("src"));
  expect(images).toEqual(file ? Array(2).fill("/agent-icons/" + file) : []);
  expect(node.textContent).toBe(file ? "" : "AGAG");
});
