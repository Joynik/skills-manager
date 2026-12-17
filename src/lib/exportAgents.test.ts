import { expect, it } from "vitest";
import { projectExportAgents } from "./exportAgents";

const target = { key: "pi", display_name: "Pi", installed: true, enabled: true, is_custom: false };
const targets = [target, { ...target, key: "other", enabled: false }];

it("uses only explicit, available project targets", () => {
  expect(projectExportAgents(targets, null, false)).toEqual([]);
  expect(projectExportAgents(targets, [], false)).toEqual([]);
  expect(projectExportAgents(targets, ["other", "missing"], false)).toEqual([]);
  expect(projectExportAgents(targets, ["pi", "other"], false)).toEqual(["pi"]);
  expect(projectExportAgents([target], null, true)).toEqual(["pi"]);
});
