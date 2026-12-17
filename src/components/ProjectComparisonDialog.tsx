import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { compareProjectSkill, type ProjectComparison, type ProjectSkill } from "../lib/tauri";
import { SkillSourceDiffViewer } from "./SkillSourceDiffViewer";

interface Props {
  projectId: string;
  name: string;
  variants: ProjectSkill[];
  initialStatus: ProjectSkill["sync_status"];
  onClose: () => void;
}

export function ProjectComparisonDialog({ projectId, name, variants, initialStatus, onClose }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(() => Math.max(0, variants.findIndex(v => v.sync_status === initialStatus)));
  const variant = variants[index];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} onCancel={onClose} aria-labelledby="comparison-title"
      className="m-auto flex max-h-[85vh] w-[880px] max-w-[94vw] flex-col overflow-hidden rounded-xl border border-border bg-surface p-0 text-primary shadow-xl backdrop:bg-black/60">
      <header className="flex shrink-0 items-center gap-3 border-b border-border-subtle px-5 py-4">
        <h2 id="comparison-title" className="min-w-0 flex-1 truncate text-[14px] font-semibold">
          {t("comparison.title")} · {name}
        </h2>
        {variants.length > 1 ? (
          <select aria-label={t("project.targetAgent")} className="rounded-lg border border-border bg-background px-2 py-1 text-[13px]"
            value={index} onChange={e => setIndex(Number(e.target.value))}>
            {variants.map((v, i) => <option key={i} value={i}>{v.agent_display_name}</option>)}
          </select>
        ) : <span className="text-[13px] text-muted">{variant.agent_display_name}</span>}
        <button type="button" className="rounded-md p-1 hover:bg-surface-hover" aria-label={t("whatsNew.close")} onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </header>
      <div key={index} className="space-y-4 overflow-y-auto p-5 text-[13px]">
        {variant.center_skill_id
          ? <ComparisonBody projectId={projectId} variant={variant} />
          : <p>{t("comparison.unmatched")}</p>}
      </div>
    </dialog>
  );
}

function ComparisonBody({ projectId, variant }: { projectId: string; variant: ProjectSkill }) {
  const { t } = useTranslation();
  const [data, setData] = useState<ProjectComparison | null>(null);
  const [failed, setFailed] = useState(false);
  const [allFiles, setAllFiles] = useState(false);
  useEffect(() => {
    let active = true;
    compareProjectSkill(projectId, variant).then(result => {
      if (active) setData(result);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [projectId, variant]);

  if (failed) return <p role="alert">{t("comparison.failed")}</p>;
  if (!data) return <p role="status">{t("common.loading")}</p>;
  const files = (allFiles ? null : data.instructions_diff) ?? data.diff;
  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold">{t(`comparison.status.${data.status}`)}</h3>
        <p className="text-secondary">{t(`comparison.reason.${data.reason}`)}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(["center", "project"] as const).map(side => (
          <div key={side} className="rounded-xl border border-border-subtle bg-background px-4 py-3">
            <div className="font-medium">{t(`comparison.${side}`)}</div>
            <div className="mt-1 text-secondary">{t("comparison.stats", {
              files: data[`${side}_files`], version: data[`${side}_version`] ?? "—",
            })}</div>
          </div>
        ))}
      </div>
      {data.instruction && <p className="break-all font-mono">{data.instruction} ↔ SKILL.md</p>}
      {data.references > 0 && <p>{t("comparison.refs", { matched: data.matched, total: data.references })}</p>}
      {data.instructions_diff && (
        <div className="app-segmented">
          {[false, true].map(full => (
            <button type="button" key={String(full)} aria-pressed={allFiles === full}
              className={"app-segmented-button " + (allFiles === full ? "app-segmented-button-active" : "")}
              onClick={() => setAllFiles(full)}>
              {t(full ? "comparison.all" : "comparison.docs")}
            </button>
          ))}
        </div>
      )}
      {files.entries.length ? (
        <>
          <p className="text-muted">{t("comparison.direction")}</p>
          {files.truncated && <p>{t("comparison.limit", { amount: files.entries.length })}</p>}
          <SkillSourceDiffViewer key={String(allFiles)} entries={files.entries} />
        </>
      ) : <p className="text-secondary">{t("comparison.noDiff")}</p>}
    </>
  );
}
