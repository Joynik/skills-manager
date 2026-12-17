import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getErrorMessage } from "../lib/error";
import { compareProjectSkill, replaceProjectPackage, type ProjectComparison, type ProjectSkill } from "../lib/tauri";

interface Props {
  projectId: string;
  variant: ProjectSkill;
  toCenter: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}

export function PackageReplacementDialog({ projectId, variant, toCenter, onClose, onDone }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<ProjectComparison>();
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    compareProjectSkill(projectId, variant).then(result => {
      if (active) setData(result);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; element.close(); };
  }, [projectId, variant]);

  const apply = async (mainOnly: boolean) => {
    if (!data || pending) return;
    setPending(true);
    try {
      await replaceProjectPackage(projectId, variant, data.snapshot, toCenter, mainOnly);
      await onDone();
    } catch (e) {
      setError(getErrorMessage(e, t("common.error")));
    } finally {
      setPending(false);
    }
  };

  return (
    <dialog ref={dialog} aria-labelledby="package-title" onCancel={e => {
      e.preventDefault();
      if (!pending) onClose();
    }} className="m-auto w-[460px] max-w-[94vw] space-y-4 rounded-xl border border-border bg-surface p-5 text-[13px] text-primary shadow-xl backdrop:bg-black/60">
      <h2 className="break-words font-semibold" id="package-title">
        {variant.name} · {t(toCenter ? "comparison.project" : "comparison.center")} → {t(toCenter ? "comparison.center" : "comparison.project")}
      </h2>
      {error || failed ? <p role="alert">{error || t("comparison.failed")}</p> : !data ? <p>{t("common.loading")}</p> : (
        <>
          <p>{t("comparison.inventory", { project: data.project_files, library: data.center_files })}</p>
          <p className="text-amber-700 dark:text-amber-400">{t("comparison.loss", {
            files: toCenter ? data.center_only_files : data.project_only_files,
          })}</p>
          <p>{t("comparison.mainHint")}</p>
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button className="app-button-secondary" disabled={pending} onClick={onClose}>{t("common.cancel")}</button>
        {data && !error && <>
          <button className="app-button-secondary" disabled={pending} onClick={() => void apply(true)}>{t("comparison.mainOnly")}</button>
          <button className="rounded-lg bg-red-600 px-3 py-1.5 text-white hover:bg-red-500 disabled:opacity-50"
            disabled={pending} onClick={() => void apply(false)}>{t("comparison.replaceAll")}</button>
        </>}
      </div>
    </dialog>
  );
}
