import { getSkillSourceInfo } from "./skillSource";
import type { ManagedSkill, SkillsShSkill } from "./tauri";

const segment = /^(?!\.{1,2}$)[\w.-]+$/;

export function skillLinks(skill: ManagedSkill) {
  const ref = skill.source_ref?.trim() ?? "";
  if (skill.source_type === "well-known") {
    const match = /^https:\/\/(?:www\.)?skills\.sh\/site\/([^/]+)\/([^/?#]+)\/?$/i.exec(ref);
    if (!match || !segment.test(match[1]) || !segment.test(match[2])) return null;
    return { source: match[1], slug: match[2], github: false, published: true };
  }
  const info = getSkillSourceInfo(skill);
  const repo = /^repo:github\.com\/([^/]+)\/([^/]+)$/.exec(info.key);
  if (!repo || !segment.test(repo[1]) || !segment.test(repo[2])) return null;
  const source = repo[1] + "/" + repo[2];
  const published = skill.source_type === "skillssh" && ref.toLowerCase().startsWith(source + "/");
  // A library rename doesn't change the original catalog ID.
  const slug = published ? ref.slice(source.length + 1)
    : skill.source_subpath?.split(/[\\/]/).filter(Boolean).pop() || skill.name;
  return { source, slug: segment.test(slug) ? slug : "", github: true, published };
}

export function catalogUrl(source: string, slug: string) {
  return "https://skills.sh/" + (source.includes("/") ? "" : "site/") + source + "/" + slug;
}

export function fromSource(items: SkillsShSkill[], source: string) {
  return items.filter(item => item.source.toLowerCase() === source.toLowerCase());
}

export function compactCount(value: number) {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + "M";
  if (value >= 1000) return (value / 1000).toFixed(1) + "K";
  return String(value);
}
