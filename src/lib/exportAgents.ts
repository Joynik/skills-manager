import type { ProjectAgentTarget } from "./tauri";

export function projectExportAgents(
  targets: ProjectAgentTarget[],
  saved: string[] | null,
  linked: boolean,
): string[] {
  const available = targets.filter(t => t.installed && t.enabled).map(t => t.key);
  // A linked workspace already identifies its single destination.
  return (saved ?? (linked ? available : [])).filter(key => available.includes(key));
}
