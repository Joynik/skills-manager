import { useMemo } from "react";
import { useApp } from "../context/AppContext";

export function useSkillDescriptions() {
  const { managedSkills, customDescriptions } = useApp();
  return useMemo(() => {
    const byId = new Map<string, string>();
    const skills = customDescriptions
      ? managedSkills.map((skill) => {
          if (!skill.custom_description) return skill;
          byId.set(skill.id, skill.custom_description);
          return { ...skill, description: skill.custom_description };
        })
      : managedSkills;
    return { skills, byId };
  }, [managedSkills, customDescriptions]);
}
