//! Read-only comparisons. Only a successful explicit sync records a common base.
use super::*;
use crate::commands::skills::{diff_files, library_dir, SourceDiffEntries};
use crate::core::content_hash::{hash_entries_reading, list_content_files_strict, ContentEntry};
use crate::core::project_scanner::ProjectSkillInfo;
use semver::Version;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;

fn key(id: &str, target: &Path) -> String {
    format!(
        "project-base:{}:{:x}",
        id,
        Sha256::digest(target.to_string_lossy().as_bytes())
    )
}

pub(super) fn remember(store: &SkillStore, id: &str, source: &Path, target: &Path) {
    let digest = |dir: &Path| {
        let files = list_content_files_strict(dir).ok()?;
        if files.is_empty() {
            return None;
        }
        hash_entries_reading(&files, true).ok()
    };
    if let Some(hash) = digest(source).filter(|h| digest(target).as_ref() == Some(h)) {
        if let Err(e) = store.set_setting(&key(id, target), &hash) {
            log::warn!("Failed to record project comparison baseline: {e}");
        }
    }
}

#[derive(Serialize)]
pub struct Comparison {
    status: &'static str,
    reason: &'static str,
    snapshot: String,
    project_only_files: usize,
    center_only_files: usize,
    project_files: usize,
    center_files: usize,
    project_version: Option<String>,
    center_version: Option<String>,
    instruction: Option<String>,
    references: usize,
    matched: usize,
    diff: Option<SourceDiffEntries>,
    instructions_diff: Option<SourceDiffEntries>,
}

fn read_small(e: &ContentEntry) -> Option<String> {
    if fs::metadata(&e.path).ok()?.len() > 256 * 1024 {
        return None;
    }
    fs::read_to_string(&e.path).ok()
}

#[derive(Default)]
struct Metadata {
    version: Option<Version>,
    origin: Option<String>,
    name: Option<String>,
}

fn metadata(files: &[ContentEntry]) -> Metadata {
    let Some(text) = files
        .iter()
        .find(|e| e.relative_path.eq_ignore_ascii_case("skill.md"))
        .and_then(read_small)
    else {
        return Metadata::default();
    };
    let text = text.replace("\r\n", "\n");
    let Some((front, _)) = text
        .strip_prefix("---\n")
        .and_then(|s| s.split_once("\n---"))
    else {
        return Metadata::default();
    };
    let Ok(doc) = serde_yaml::from_str::<serde_yaml::Value>(front) else {
        return Metadata::default();
    };
    let value = |field: &str| {
        doc.get(field)
            .and_then(|v| v.as_str())
            .or_else(|| doc.get("metadata")?.get(field)?.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    Metadata {
        version: value("version").and_then(|v| Version::parse(v.trim_start_matches('v')).ok()),
        origin: value("repository")
            .or_else(|| value("source"))
            .filter(|s| s.starts_with("https://"))
            .map(normalize),
        name: value("name").map(str::to_owned),
    }
}

fn normalize(url: &str) -> String {
    url.trim_end_matches('/')
        .trim_end_matches(".git")
        .to_owned()
}

// Only compare commits of the skill's own checkout. A parent project's HEAD
// says nothing about a copied skill. Verify both trees against actual files.
fn git_order(
    root: &Path,
    center: &SkillRecord,
    project: &[ContentEntry],
    library: &[ContentEntry],
) -> Option<std::cmp::Ordering> {
    if !root.join(".git").is_dir() {
        return None;
    }
    let repo = git2::Repository::open(root).ok()?;
    let remote = repo.find_remote("origin").ok()?;
    let origin = center
        .source_ref_resolved
        .as_deref()
        .or(center.source_ref.as_deref())?;
    if normalize(remote.url()?) != normalize(origin) {
        return None;
    }
    let head = repo.head().ok()?.peel_to_commit().ok()?;
    let base = repo
        .find_commit(git2::Oid::from_str(center.source_revision.as_deref()?).ok()?)
        .ok()?;
    let matches = |commit: &git2::Commit, files: &[ContentEntry]| -> Option<()> {
        let tree = commit.tree().ok()?;
        let mut count = 0;
        let mut valid = true;
        tree.walk(git2::TreeWalkMode::PreOrder, |prefix, entry| {
            if entry.kind() == Some(git2::ObjectType::Tree) {
                return git2::TreeWalkResult::Ok;
            }
            let path = format!("{}{}", prefix, entry.name().unwrap_or_default());
            if path.split('/').any(|n| {
                matches!(n, ".gitignore" | ".DS_Store" | "Thumbs.db" | "__pycache__")
                    || n.ends_with(".pyc")
            }) {
                return git2::TreeWalkResult::Ok;
            }
            count += 1;
            valid &= files.iter().any(|f| {
                f.relative_path == path
                    && git2::Oid::hash_file(git2::ObjectType::Blob, &f.path).ok()
                        == Some(entry.id())
                    && (cfg!(not(unix)) || f.is_executable() == (entry.filemode() == 0o100755))
            });
            git2::TreeWalkResult::Ok
        })
        .ok()?;
        (valid && count == files.len()).then_some(())
    };
    matches(&head, project)?;
    matches(&base, library)?;
    if repo.graph_descendant_of(head.id(), base.id()).ok()? {
        Some(std::cmp::Ordering::Greater)
    } else if repo.graph_descendant_of(base.id(), head.id()).ok()? {
        Some(std::cmp::Ordering::Less)
    } else {
        Some(std::cmp::Ordering::Equal)
    }
}

fn agent_layout(files: &[ContentEntry], agent: &str) -> Option<String> {
    let agent = match agent {
        "claude_code" => "claude",
        other => other,
    };
    if agent.is_empty()
        || !agent
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return None;
    }
    let name = format!("skill-{agent}.md");
    files
        .iter()
        .any(|e| e.relative_path == name)
        .then(|| agent.to_string())
}

// Project the agent's actual instructions into the paths used on installation.
// Never treat this projection as proof that the physical folders are identical.
fn instructions(files: &[ContentEntry], agent: Option<&str>) -> Vec<ContentEntry> {
    let main = agent
        .map(|a| format!("skill-{a}.md"))
        .unwrap_or_else(|| "SKILL.md".into());
    let prefix = agent.map(|a| format!("skills/{a}/")).unwrap_or_default();
    let mut view: Vec<_> = files
        .iter()
        .filter_map(|f| {
            let path = if f.relative_path.eq_ignore_ascii_case(&main) {
                "SKILL.md"
            } else {
                let rel = f.relative_path.strip_prefix(&prefix)?;
                if !rel.starts_with("references/") {
                    return None;
                }
                rel
            };
            let mut mapped = f.clone();
            mapped.relative_path = path.into();
            Some(mapped)
        })
        .collect();
    view.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    view
}

fn layout(files: &[ContentEntry]) -> BTreeSet<&str> {
    files
        .iter()
        .map(|f| f.relative_path.as_str())
        .filter(|s| !s.ends_with(".bak") && *s != ".graphify_version")
        .collect()
}

fn compare(
    store: Option<&SkillStore>,
    skill: &ProjectSkillInfo,
    center: &SkillRecord,
    preview: bool,
) -> anyhow::Result<Comparison> {
    let root = Path::new(&skill.path);
    let local = list_content_files_strict(root)?;
    let library = list_content_files_strict(Path::new(&center.central_path))?;
    anyhow::ensure!(!local.is_empty() && !library.is_empty(), "Empty skill");
    let a = hash_entries_reading(&local, true)?;
    let b = hash_entries_reading(&library, true)?;
    let agent = if a != b && agent_layout(&local, &skill.agent).is_none() {
        agent_layout(&library, &skill.agent)
    } else {
        None
    };
    let left = instructions(&library, agent.as_deref());
    let right = instructions(&local, None);
    let mut p = metadata(&right);
    let c = metadata(&left);
    if p.version.is_none() && skill.dir_name == "graphify" {
        p.version = local
            .iter()
            .find(|f| f.relative_path == ".graphify_version")
            .and_then(read_small)
            .and_then(|v| Version::parse(v.trim()).ok());
    }
    let has_main = |files: &[ContentEntry]| files.iter().any(|f| f.relative_path == "SKILL.md");
    let same_instructions = a != b
        && has_main(&left)
        && has_main(&right)
        && hash_entries_reading(&left, true)? == hash_entries_reading(&right, true)?;
    let baseline = store
        .filter(|_| a != b)
        .and_then(|s| s.get_setting(&key(&center.id, root)).ok().flatten());
    let common_origin =
        p.origin.is_some() && p.origin == c.origin && p.name.is_some() && p.name == c.name;
    let direction = |order: std::cmp::Ordering| match order {
        std::cmp::Ordering::Less => "center_newer",
        std::cmp::Ordering::Greater => "project_newer",
        std::cmp::Ordering::Equal => "diverged",
    };
    let paths_a = layout(&local);
    let paths_b = layout(&library);
    let packaged = agent.is_some()
        || (paths_a != paths_b
            && (paths_a.is_subset(&paths_b)
                || paths_b.is_subset(&paths_a)
                || paths_a.intersection(&paths_b).count() * 2 < paths_a.len().max(paths_b.len())));
    let versions = p
        .version
        .as_ref()
        .zip(c.version.as_ref())
        .filter(|_| common_origin);
    let (status, reason) = if a == b {
        ("in_sync", "equal")
    } else if same_instructions
        && (packaged || layout(&left) == paths_b && layout(&right) == paths_a)
    {
        ("instructions", "instructions")
    } else if let Some(hash) = baseline {
        if hash == a {
            ("center_changed", "baseline")
        } else if hash == b {
            ("project_changed", "baseline")
        } else {
            ("diverged", "both")
        }
    } else if let Some(order) = git_order(root, center, &local, &library) {
        (direction(order), "git")
    } else if packaged {
        ("package", "package")
    } else if let Some((project_version, center_version)) = versions {
        let order = project_version.cmp_precedence(center_version);
        if order.is_eq() {
            ("diverged", "unknown")
        } else {
            (direction(order), "version")
        }
    } else {
        ("diverged", "unknown")
    };
    let refs = |entries: &[ContentEntry]| {
        entries
            .iter()
            .filter(|e| e.relative_path.starts_with("references/"))
            .count()
    };
    let mut matched = 0;
    if preview {
        for f in right
            .iter()
            .filter(|f| f.relative_path.starts_with("references/"))
        {
            if let Some(other) = left.iter().find(|e| e.relative_path == f.relative_path) {
                if fs::read(&f.path)? == fs::read(&other.path)? {
                    matched += 1;
                }
            }
        }
    }
    let common_files = if preview {
        let names: BTreeSet<_> = local.iter().map(|e| &e.relative_path).collect();
        library
            .iter()
            .filter(|e| names.contains(&e.relative_path))
            .count()
    } else {
        0
    };
    Ok(Comparison {
        status,
        reason,
        snapshot: format!("{a}:{b}"),
        project_only_files: local.len() - common_files,
        center_only_files: library.len() - common_files,
        project_files: local.len(),
        center_files: library.len(),
        project_version: p.version.map(|v| v.to_string()),
        center_version: c.version.map(|v| v.to_string()),
        instruction: agent.map(|a| format!("skill-{a}.md")),
        matched,
        references: refs(&left)
            + right
                .iter()
                .filter(|f| {
                    f.relative_path.starts_with("references/")
                        && !left.iter().any(|e| e.relative_path == f.relative_path)
                })
                .count(),
        diff: preview.then(|| diff_files(&library, &local, 1000)),
        instructions_diff: (preview && (has_main(&left) || has_main(&right)))
            .then(|| diff_files(&left, &right, 200)),
    })
}

pub(super) fn status(
    store: Option<&SkillStore>,
    skill: &ProjectSkillInfo,
    managed: Option<&SkillRecord>,
) -> String {
    let Some(center) = managed else {
        return "project_only".into();
    };
    // Project symlinks usually point straight to the library. The scanner
    // has already walked this directory, so avoid two more reads of it.
    if store.is_some()
        && skill.content_hash.is_some()
        && fs::canonicalize(&skill.path)
            .is_ok_and(|p| fs::canonicalize(&center.central_path).is_ok_and(|c| p == c))
    {
        return "in_sync".into();
    }
    compare(store, skill, center, false)
        .map(|c| c.status)
        .unwrap_or("diverged")
        .into()
}

#[tauri::command]
pub async fn compare_project_skill(
    store: State<'_, Arc<SkillStore>>,
    project_id: String,
    skill_relative_path: String,
    agent: String,
    center_id: String,
) -> Result<Comparison, AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (skill, center) = checked_pair(
            &store,
            &project_id,
            &skill_relative_path,
            &agent,
            &center_id,
        )?;
        compare(Some(&store), &skill, &center, true).map_err(AppError::io)
    })
    .await?
}

fn checked_pair(
    store: &SkillStore,
    project_id: &str,
    skill_relative_path: &str,
    agent: &str,
    center_id: &str,
) -> Result<(ProjectSkillInfo, SkillRecord), AppError> {
    ensure_safe_skill_relative_path(skill_relative_path)?;
    let record = get_project_record(store, project_id)?;
    let skills = read_workspace_skills(&record, &agent_skill_configs(store));
    let skill = skills
        .iter()
        .find(|s| s.relative_path == skill_relative_path && s.agent == agent)
        .ok_or_else(|| AppError::not_found("Missing project skill"))?;
    let all = store.get_all_skills().map_err(AppError::db)?;
    let center = find_best_center_match(skill, &all)
        .filter(|m| m.id == center_id)
        .ok_or_else(|| AppError::not_found("Library match changed"))?;
    let library = library_dir(&center.central_path)?;
    let (enabled, disabled) = resolve_agent_skills_roots(store, &record, agent)
        .ok_or_else(|| AppError::not_found("Missing agent"))?;
    let path = fs::canonicalize(&skill.path)?;
    let library = fs::canonicalize(library)?;
    let root = fs::canonicalize(crate::core::central_repo::skills_dir())?;
    if library == root || !library.starts_with(&root) {
        return Err(AppError::invalid_input("Skill outside library"));
    }
    if path != library
        && ![Some(enabled), disabled]
            .into_iter()
            .flatten()
            .filter_map(|r| fs::canonicalize(r).ok())
            .any(|r| path.starts_with(r))
    {
        return Err(AppError::invalid_input("Skill outside workspace"));
    }

    Ok((skill.clone(), center.clone()))
}

fn copy_main(source: &Path, destination: &Path) -> Result<(), AppError> {
    use std::io::Write;
    let src = source.join("SKILL.md");
    let dst = destination.join("SKILL.md");
    let meta = fs::symlink_metadata(&dst)?;
    if !meta.is_file() || !fs::symlink_metadata(&src)?.is_file() {
        return Err(AppError::invalid_input("Expected regular SKILL.md files"));
    }
    let mut tmp = tempfile::NamedTempFile::new_in(destination)?;
    tmp.write_all(&fs::read(src)?)?;
    tmp.as_file().set_permissions(meta.permissions())?;
    tmp.persist(dst).map_err(|err| err.error)?;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn replace_project_package(
    store: State<'_, Arc<SkillStore>>,
    project_id: String,
    skill_relative_path: String,
    agent: String,
    center_id: String,
    snapshot: String,
    to_center: bool,
    main_only: bool,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock =
            RepoLock::acquire_foreground("replace project package").map_err(AppError::io)?;
        let (skill, center) = checked_pair(
            &store,
            &project_id,
            &skill_relative_path,
            &agent,
            &center_id,
        )?;
        let current = compare(Some(&store), &skill, &center, false).map_err(AppError::io)?;
        if current.snapshot != snapshot || !matches!(current.status, "package" | "instructions") {
            return Err(AppError::invalid_input("Files changed. Compare again."));
        }
        let project = Path::new(&skill.path);
        let library = Path::new(&center.central_path);
        let real_project = fs::canonicalize(project)?;
        let real_library = fs::canonicalize(library)?;
        if project.is_symlink()
            || library.is_symlink()
            || real_project.starts_with(&real_library)
            || real_library.starts_with(&real_project)
        {
            return Err(AppError::invalid_input("Cannot replace a linked package"));
        }
        if !main_only {
            return if to_center {
                import_project_skill_locked(&store, project_id, skill_relative_path, agent, true)
                    .map(|_| ())
            } else {
                replace_project_copy(&store, &project_id, &skill_relative_path, &agent, true)
            };
        }
        if to_center {
            copy_main(project, library)?;
            let hash = crate::core::content_hash::hash_directory(library).map_err(AppError::io)?;
            let meta = crate::core::skill_metadata::parse_skill_md(library);
            store
                .update_skill_after_install(
                    &center.id,
                    &center.name,
                    meta.description.as_deref(),
                    center.source_revision.as_deref(),
                    center.remote_revision.as_deref(),
                    Some(&hash),
                    "local_only",
                )
                .map_err(AppError::db)?;
            sync_metadata::write_all_from_db_unlocked(&store).map_err(AppError::io)?;
        } else {
            copy_main(library, project)?;
        }
        Ok(())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::super::tests::{sample_managed_skill, sample_project_skill};
    use super::*;
    use tempfile::tempdir;

    fn pair(tmp: &Path) -> (ProjectSkillInfo, SkillRecord) {
        let (p, c) = (tmp.join("project"), tmp.join("library"));
        for root in [&p, &c] {
            fs::create_dir(root).unwrap();
            fs::write(root.join("SKILL.md"), "common").unwrap();
        }
        let mut project = sample_project_skill(p.to_string_lossy().into(), None, None);
        project.agent = "codex".into();
        (
            project,
            sample_managed_skill(c.to_string_lossy().into(), None, 0),
        )
    }

    #[test]
    fn main_only_preserves_extra_files_in_both_directions() {
        let tmp = tempdir().unwrap();
        let (p, c) = pair(tmp.path());
        let project = Path::new(&p.path);
        let library = Path::new(&c.central_path);
        fs::write(library.join("extra"), "protected").unwrap();
        fs::write(project.join("SKILL.md"), "local").unwrap();
        let before = compare(None, &p, &c, true).unwrap();
        assert_eq!(before.status, "package");
        assert_eq!(before.center_only_files, 1);
        copy_main(project, library).unwrap();
        assert_eq!(
            fs::read_to_string(library.join("SKILL.md")).unwrap(),
            "local"
        );
        assert_eq!(
            fs::read_to_string(library.join("extra")).unwrap(),
            "protected"
        );
        assert_ne!(
            compare(None, &p, &c, true).unwrap().snapshot,
            before.snapshot
        );
        fs::write(library.join("SKILL.md"), "library").unwrap();
        copy_main(library, project).unwrap();
        assert!(!project.join("extra").exists());
        assert_eq!(
            fs::read_to_string(project.join("SKILL.md")).unwrap(),
            "library"
        );
    }

    #[test]
    fn codex_payload_and_full_package_are_distinct_comparisons() {
        let tmp = tempdir().unwrap();
        let (mut p, c) = pair(tmp.path());
        p.dir_name = "graphify".into();
        let project = Path::new(&p.path);
        let library = Path::new(&c.central_path);
        fs::write(library.join("skill-codex.md"), "common").unwrap();
        fs::write(library.join("SKILL.md"), "generic").unwrap();
        fs::write(project.join(".graphify_version"), "0.9.130").unwrap();
        fs::write(project.join("SKILL.md.bak"), "backup").unwrap();
        for dir in [
            library.join("skills/codex/references"),
            project.join("references"),
        ] {
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("help.md"), "same").unwrap();
        }
        let result = compare(None, &p, &c, true).unwrap();
        assert_eq!(result.status, "instructions");
        assert_eq!(result.project_version.as_deref(), Some("0.9.130"));
        assert_eq!((result.matched, result.references), (1, 1));
        assert!(result.instructions_diff.unwrap().entries.is_empty());
        assert!(!result.diff.unwrap().entries.is_empty());
        fs::write(project.join("references/help.md"), "edit").unwrap();
        let changed = compare(None, &p, &c, true).unwrap();
        assert_eq!(changed.status, "package");
        let diff = changed.instructions_diff.unwrap();
        assert_eq!(diff.entries[0].original_text.as_deref(), Some("same"));
        assert_eq!(diff.entries[0].updated_text.as_deref(), Some("edit"));
    }

    #[test]
    fn compact_beads_is_not_an_old_release() {
        let tmp = tempdir().unwrap();
        let (p, c) = pair(tmp.path());
        let library = Path::new(&c.central_path);
        fs::write(library.join("SKILL.md"), "---\nversion: 0.60.0\n---\nfull").unwrap();
        fs::create_dir(library.join("commands")).unwrap();
        fs::write(library.join("commands/prime.md"), "help").unwrap();
        assert_eq!(status(None, &p, Some(&c)), "package");
    }

    #[test]
    fn versions_require_a_common_source_and_name() {
        let tmp = tempdir().unwrap();
        let (p, c) = pair(tmp.path());
        let doc = |version: &str, source: &str| {
            format!("---\nname: demo\nversion: {version}\nrepository: https://example.org/{source}\n---\n")
        };
        let write =
            |v: &str, r: &str| fs::write(Path::new(&p.path).join("SKILL.md"), doc(v, r)).unwrap();
        fs::write(
            Path::new(&c.central_path).join("SKILL.md"),
            doc("1.9.0", "repo"),
        )
        .unwrap();
        write("1.10.0", "other");
        assert_eq!(status(None, &p, Some(&c)), "diverged");
        write("1.10.0", "repo");
        assert_eq!(status(None, &p, Some(&c)), "project_newer");
        write("1.8.0", "repo");
        assert_eq!(status(None, &p, Some(&c)), "center_newer");
    }

    #[test]
    fn verified_base_distinguishes_one_and_two_sided_edits() {
        let tmp = tempdir().unwrap();
        let store = SkillStore::new(&tmp.path().join("test.db")).unwrap();
        let (p, c) = pair(tmp.path());
        let (a, b) = (Path::new(&p.path), Path::new(&c.central_path));
        remember(&store, &c.id, b, a);
        let check = || status(Some(&store), &p, Some(&c));
        assert_eq!(check(), "in_sync");
        fs::write(a.join("SKILL.md"), "one").unwrap();
        assert_eq!(check(), "project_changed");
        fs::write(b.join("SKILL.md"), "two").unwrap();
        assert_eq!(check(), "diverged");
        fs::write(a.join("SKILL.md"), "common").unwrap();
        assert_eq!(check(), "center_changed");
    }

    #[test]
    fn git_requires_matching_trees_and_ancestry() {
        let tmp = tempdir().unwrap();
        let (p, mut c) = pair(tmp.path());
        let root = Path::new(&p.path);
        let repo = git2::Repository::init(root).unwrap();
        let url = "https://example.org/demo.git";
        repo.remote("origin", url).unwrap();
        c.source_ref = Some(url.into());
        let commit = |text: &str, parents: &[&git2::Commit]| {
            fs::write(root.join("SKILL.md"), text).unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("SKILL.md")).unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let sig = git2::Signature::now("Test", "test@example.org").unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, text, &tree, parents)
                .unwrap()
        };
        let base = commit("common", &[]);
        c.source_revision = Some(base.to_string());
        commit("next", &[&repo.find_commit(base).unwrap()]);
        assert_eq!(status(None, &p, Some(&c)), "project_newer");
        fs::write(root.join("SKILL.md"), "uncommitted").unwrap();
        assert_eq!(status(None, &p, Some(&c)), "diverged");
    }

    #[test]
    fn a_backup_file_does_not_imply_a_newer_release() {
        let tmp = tempdir().unwrap();
        let (p, c) = pair(tmp.path());
        fs::write(Path::new(&p.path).join("SKILL.md.bak"), "old").unwrap();
        assert_eq!(status(None, &p, Some(&c)), "instructions");
        fs::write(Path::new(&p.path).join("SKILL.md"), "edit").unwrap();
        assert_eq!(status(None, &p, Some(&c)), "diverged");
    }
}
