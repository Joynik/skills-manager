import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Copy, DownloadCloud, Github, Star } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "sonner";
import { catalogUrl, compactCount, fromSource, skillLinks } from "../lib/skillLinks";
import { searchSkillssh, type ManagedSkill } from "../lib/tauri";

type Links = NonNullable<ReturnType<typeof skillLinks>>;
type Stats = { stars?: number; installs?: number; indexed?: boolean };

// Revalidate on every open. Only simultaneous readers share the same request.
const pending = new Map<string, Promise<Stats>>();
const previous = new Map<string, Stats>();
function refresh(key: string, load: () => Promise<Stats>): Promise<Stats> {
  const hit = pending.get(key);
  if (hit) return hit;
  const request = load().then(result => {
    if (previous.size >= 128) previous.delete(previous.keys().next().value!);
    previous.set(key, result);
    return result;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export function SkillLinks({ skill }: { skill: ManagedSkill }) {
  const links = skillLinks(skill);
  return links && <LinksSection key={JSON.stringify([skill.id, links])} links={links} name={skill.name} />;
}

function LinksSection({ links, name }: { links: Links; name: string }) {
  const { source, slug, published, github } = links;
  const { t, i18n } = useTranslation();
  const starsKey = "stars:" + source;
  const catalogKey = "catalog:" + source + "/" + slug;
  const [stats, setStats] = useState<Stats>(() => ({
    ...previous.get(starsKey), ...previous.get(catalogKey),
  }));
  const [fresh, setFresh] = useState({ stars: false, installs: false });
  useEffect(() => {
    let active = true;
    const show = (next: Stats) => {
      if (active) setStats(previous => ({ ...previous, ...next }));
    };
    const lookup = () => refresh(catalogKey, async () => {
      const results = fromSource(await searchSkillssh(source, 100), source);
      let item = results.find(row => row.skill_id === slug);
      if (!item && slug.length >= 2 && published) {
        item = fromSource(await searchSkillssh(slug, 60), source).find(row => row.skill_id === slug);
      }
      return { installs: item?.installs, indexed: results.length > 0 || !!item };
    }).then(result => {
      show(result);
      if (active) setFresh(old => ({ ...old, installs: true }));
    }).catch(() => { /* Keep the last known count marked as stale. */ });
    if (published) void lookup();
    if (github) {
      void refresh(starsKey, async () => {
        const response = await fetch("https://api.github.com/repos/" + source, {
          signal: AbortSignal.timeout(8000), cache: "no-cache", credentials: "omit", referrerPolicy: "no-referrer",
        });
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json();
        if (!Number.isInteger(data.stargazers_count) || data.private !== false) throw new Error("Invalid public repository");
        return { stars: data.stargazers_count };
      }).then(result => {
        show(result);
        if (active) setFresh(old => ({ ...old, stars: true }));
        // Don't send private Git repository names to the public catalog.
        if (active && !published && result.stars !== undefined) void lookup();
      }).catch(() => { /* Links remain usable offline or when rate limited. */ });
    }
    return () => { active = false; };
  }, [source, slug, published, github, starsKey, catalogKey]);

  const row = (service: "GitHub" | "skills.sh", url: string, count?: number) => {
    const isGit = service === "GitHub";
    const Metric = isGit ? Star : DownloadCloud;
    const copy = t("skillLinks.copy", { service });
    const error = () => toast.error(t("common.error"));
    const stale = !(isGit ? fresh.stars : fresh.installs);
    const metric = count == null ? "" : t(isGit ? "skillLinks.stars" : "skillLinks.installs", {
      value: count.toLocaleString(i18n.language),
    });
    return (
      <div className="flex items-center gap-1">
        <button type="button" title={url} onClick={() => openUrl(url).catch(error)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-[13px] text-accent-light hover:underline">
          {isGit ? <Github className="h-4 w-4" /> :
            <img src="https://skills.sh/favicon.ico" alt="" className="h-4 w-4 rounded-md" />}
          {service}
          <span className="ml-auto" />
          {count != null && <span title={stale ? t("skillLinks.previous", { metric }) : metric} aria-label={stale ? t("skillLinks.previous", { metric }) : metric}
            className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-background px-1.5 text-[12px] text-muted">
            <Metric className="h-3 w-3" />{stale && "≈"}{compactCount(count)}
          </span>}
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
        <button type="button" title={copy} aria-label={copy}
          className="rounded-md p-1 text-muted hover:bg-surface-hover hover:text-secondary"
          onClick={() => writeText(url).then(() => toast.success(t("skillLinks.copied"))).catch(error)}>
          <Copy className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  };

  return (
    <section className="px-5 py-4">
      <h3 className="app-section-title">{t("skillLinks.title")}</h3>
      <div className="mt-2 flex items-center gap-2 text-[13px] font-semibold text-secondary">
        {github && <img src={"https://github.com/" + source.split("/")[0] + ".png?size=48"}
          alt="" className="h-6 w-6 rounded-full border border-border-subtle" />}
        <span className="break-all">{name}</span>
      </div>
      {(published || stats.indexed) && (
        <Link to={"/install?tab=market&source=" + encodeURIComponent(source)}
          title={t("install.onlyThisContributor")}
          className="my-2 inline-block max-w-full break-all rounded-full bg-accent-bg px-1.5 py-0.5 text-[13px] font-medium leading-4 text-accent-light hover:bg-accent-bg/80">
          @{source}
        </Link>
      )}
      {github && row("GitHub", "https://github.com/" + source, stats.stars)}
      {slug && (published || stats.installs != null) && row("skills.sh", catalogUrl(source, slug), stats.installs)}
    </section>
  );
}
