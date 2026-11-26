use anyhow::{Context, Result};
use std::path::Path;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tracing::info;

pub struct ComposeRunner;

/// Actions that work on an existing project without a compose file
/// (operate purely on project-labelled resources via `docker compose -p`).
/// `up` and `pull` need service definitions, so they require a compose file.
pub fn project_action_allowed(action: &str) -> bool {
    matches!(action, "down" | "restart" | "stop" | "start")
}

fn action_args(action: &str) -> Result<Vec<&'static str>> {
    match action {
        "up" => Ok(vec!["up", "-d", "--remove-orphans"]),
        // Rebuild the service images before starting them. Kept separate from
        // plain `up` because it rebuilds every image that has a build section,
        // which is slow and changes images under the user's feet.
        "up-build" => Ok(vec!["up", "-d", "--build", "--remove-orphans"]),
        "down" => Ok(vec!["down"]),
        "restart" => Ok(vec!["restart"]),
        "pull" => Ok(vec!["pull"]),
        "stop" => Ok(vec!["stop"]),
        "start" => Ok(vec!["start"]),
        _ => anyhow::bail!("Unknown compose action: {}", action),
    }
}

/// Build the `docker compose` argument list.
///
/// When the daemon's view of the project directory differs from this process's
/// view — which is the case whenever gisco runs in a container — the project
/// directory is pointed at the daemon's path so that relative paths in the
/// compose file resolve to something the daemon can actually see. Without it,
/// the daemon is handed a container-only path, creates it as a directory, and
/// the container ends up with a directory where a file was expected.
///
/// The `.env` file is passed explicitly, because moving the project directory
/// would otherwise leave Compose looking for it in a directory this process
/// cannot read.
fn compose_args(
    stack_dir: &Path,
    project_dir: &Path,
    compose_file: &str,
    action_args: &[&str],
) -> Vec<String> {
    let mut args: Vec<String> = vec!["compose".to_string()];
    if project_dir != stack_dir {
        args.push("--project-directory".to_string());
        args.push(project_dir.to_string_lossy().to_string());
        let env_file = stack_dir.join(".env");
        if env_file.exists() {
            args.push("--env-file".to_string());
            args.push(env_file.to_string_lossy().to_string());
        }
    }
    args.push("-f".to_string());
    args.push(compose_file.to_string());
    args.extend(action_args.iter().map(|a| a.to_string()));
    args
}

/// A volume declared in a stack's compose file, under the name Compose
/// resolves for it (the `name:` override when present, the project-prefixed
/// default otherwise).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeclaredVolume {
    pub name: String,
    /// `external: true` volumes are created outside this project, so the stack
    /// must never delete them.
    pub external: bool,
}

/// What a stack's compose file says about its volumes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StackVolumes {
    /// The project name Compose resolves for the file, used to recognise the
    /// volumes it created by label. `None` when it was not in the output.
    pub project: Option<String>,
    pub volumes: Vec<DeclaredVolume>,
}

/// Read the volumes a stack's compose file declares, as Compose resolves them.
///
/// `config --format json` is used rather than parsing the YAML here because it
/// applies the same `.env` interpolation and `name:` overrides Compose applies
/// when creating the volumes: a volume named `${BACKUP_VOL}` is matched by the
/// name it really has. Anonymous volumes are not listed — `down` removes them
/// itself.
fn parse_config_volumes(config_json: &str) -> Option<StackVolumes> {
    let doc: serde_json::Value = serde_json::from_str(config_json).ok()?;
    let project = doc.get("name").and_then(|n| n.as_str()).map(str::to_string);
    let mut volumes = Vec::new();
    // A file without a top-level `volumes:` key renders no `volumes` field.
    if let Some(map) = doc.get("volumes").and_then(|v| v.as_object()) {
        for (key, spec) in map {
            let name = spec
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or(key)
                .to_string();
            let external = spec
                .get("external")
                .and_then(|e| e.as_bool())
                .unwrap_or(false);
            volumes.push(DeclaredVolume { name, external });
        }
    }
    volumes.sort_by(|a, b| a.name.cmp(&b.name));
    Some(StackVolumes { project, volumes })
}

impl ComposeRunner {
    /// Read the volumes a stack's compose file declares (see
    /// [`parse_config_volumes`] for why the Compose CLI is asked rather than
    /// the YAML being parsed directly).
    pub async fn project_volumes(
        stack_dir: &Path,
        project_dir: &Path,
        compose_file: &str,
    ) -> Result<StackVolumes> {
        let owned = compose_args(
            stack_dir,
            project_dir,
            compose_file,
            &["config", "--format", "json"],
        );
        let args: Vec<&str> = owned.iter().map(String::as_str).collect();
        let output = Command::new("docker")
            .current_dir(stack_dir)
            .args(&args)
            .stdin(Stdio::null())
            .output()
            .await
            .context("Running docker compose config")?;
        if !output.status.success() {
            anyhow::bail!(
                "docker compose config failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        parse_config_volumes(&String::from_utf8_lossy(&output.stdout))
            .context("Reading volumes from docker compose config output")
    }

    /// Run a compose action, resolving relative paths against `project_dir`.
    ///
    /// `project_dir` is the directory the *Docker daemon* sees for this stack,
    /// which differs from `stack_dir` when gisco runs in a container: the
    /// Compose CLI resolves relative paths in the compose file against its own
    /// filesystem, but the daemon resolves the bind mounts it is handed. Pointing
    /// Compose at the daemon's view of the directory makes the two agree.
    ///
    /// `stack_dir` is still the working directory, so the project name and the
    /// `.env` lookup are unchanged.
    pub async fn run_compose(
        stack_dir: &Path,
        project_dir: &Path,
        compose_file: &str,
        action: &str,
        tx: Option<mpsc::Sender<String>>,
    ) -> Result<bool> {
        // `pull` alone leaves the running containers on the old image; a
        // subsequent manual `up` can race with them and produce duplicate,
        // hash-prefixed containers. Pull and recreate atomically instead.
        if action == "pull" {
            info!(
                "Running docker compose down+pull+up in {:?} (project dir {:?}) with file '{}'",
                stack_dir, project_dir, compose_file
            );
            let down_args = compose_args(stack_dir, project_dir, compose_file, &["down"]);
            let down_full: Vec<&str> = down_args.iter().map(|s| s.as_str()).collect();
            // down is best-effort here: a never-up stack has nothing to stop.
            let _ = Self::execute(stack_dir, &down_full, "down", tx.clone()).await;
            let pull_args = compose_args(stack_dir, project_dir, compose_file, &["pull"]);
            let pull_full: Vec<&str> = pull_args.iter().map(|s| s.as_str()).collect();
            let ok = Self::execute(stack_dir, &pull_full, "pull", tx.clone()).await?;
            if !ok {
                return Ok(false);
            }
            let up_args = compose_args(
                stack_dir,
                project_dir,
                compose_file,
                &["up", "-d", "--remove-orphans"],
            );
            let up_full: Vec<&str> = up_args.iter().map(|s| s.as_str()).collect();
            return Self::execute(stack_dir, &up_full, "up", tx).await;
        }

        let args = action_args(action)?;

        info!(
            "Running docker compose in {:?} (project dir {:?}) with file '{}' action '{}'",
            stack_dir, project_dir, compose_file, action
        );

        let owned = compose_args(stack_dir, project_dir, compose_file, &args);
        let full_args: Vec<&str> = owned.iter().map(|s| s.as_str()).collect();
        Self::execute(stack_dir, &full_args, action, tx).await
    }

    /// Run a compose action against an external project (no stack directory,
    /// no compose file) via `docker compose -p <project> <action>`.
    pub async fn run_compose_project(
        work_dir: &Path,
        project: &str,
        action: &str,
        tx: Option<mpsc::Sender<String>>,
    ) -> Result<bool> {
        if !project_action_allowed(action) {
            anyhow::bail!(
                "Action '{}' requires a compose file and is not supported for external stacks",
                action
            );
        }
        let args = action_args(action)?;

        info!(
            "Running docker compose -p '{}' action '{}'",
            project, action
        );

        let mut full_args: Vec<&str> = vec!["compose", "-p", project];
        full_args.extend(args);
        Self::execute(work_dir, &full_args, action, tx).await
    }

    async fn execute(
        dir: &Path,
        args: &[&str],
        action: &str,
        tx: Option<mpsc::Sender<String>>,
    ) -> Result<bool> {
        let mut cmd = Command::new("docker");
        cmd.current_dir(dir)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .with_context(|| format!("Failed to spawn docker compose for action '{}'", action))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let tx_out = tx.clone();
        let out_task = tokio::spawn(async move {
            if let Some(stdout) = stdout {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if let Some(tx) = &tx_out {
                        let _ = tx.send(line).await;
                    }
                }
            }
        });

        let tx_err = tx.clone();
        let err_task = tokio::spawn(async move {
            if let Some(stderr) = stderr {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if let Some(tx) = &tx_err {
                        let _ = tx.send(line).await;
                    }
                }
            }
        });

        let status = child.wait().await?;
        let _ = tokio::join!(out_task, err_task);

        if status.success() {
            if let Some(tx) = &tx {
                let _ = tx
                    .send(format!(
                        "[gisco] Action '{}' completed successfully.",
                        action
                    ))
                    .await;
            }
            Ok(true)
        } else {
            let code = status.code().unwrap_or(-1);
            if let Some(tx) = &tx {
                let _ = tx
                    .send(format!(
                        "[gisco] Action '{}' failed with code {}.",
                        action, code
                    ))
                    .await;
            }
            anyhow::bail!(
                "Docker compose action '{}' failed with code {}",
                action,
                code
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_project_action_allowed() {
        for action in ["down", "restart", "stop", "start"] {
            assert!(project_action_allowed(action), "{}", action);
        }
        for action in ["up", "pull", "logs", ""] {
            assert!(!project_action_allowed(action), "{}", action);
        }
    }

    #[test]
    fn test_action_args_rejects_unknown() {
        assert!(action_args("up").is_ok());
        assert!(action_args("bogus").is_err());
    }

    #[test]
    fn test_action_args_for_up_and_up_build() {
        assert_eq!(
            action_args("up").unwrap(),
            vec!["up", "-d", "--remove-orphans"]
        );
        // `--build` rebuilds the images before starting them.
        assert_eq!(
            action_args("up-build").unwrap(),
            vec!["up", "-d", "--build", "--remove-orphans"]
        );
    }

    #[test]
    fn test_up_build_needs_a_compose_file() {
        // External stacks have no compose file, so neither `up` nor `up-build`
        // can be run against them.
        assert!(!project_action_allowed("up"));
        assert!(!project_action_allowed("up-build"));
    }

    #[test]
    fn test_compose_args_are_plain_when_the_views_agree() {
        let args = compose_args(
            Path::new("/data/stacks/demo"),
            Path::new("/data/stacks/demo"),
            "compose.yml",
            &["up", "-d"],
        );
        assert_eq!(args, vec!["compose", "-f", "compose.yml", "up", "-d"]);
    }

    #[test]
    fn test_compose_args_point_at_the_daemons_view_when_it_differs() {
        let args = compose_args(
            Path::new("/stacks/demo"),
            Path::new("/home/user/stacks/demo"),
            "compose.yml",
            &["up", "-d"],
        );
        assert_eq!(
            args,
            vec![
                "compose",
                "--project-directory",
                "/home/user/stacks/demo",
                "-f",
                "compose.yml",
                "up",
                "-d",
            ]
        );
    }

    #[test]
    fn test_compose_args_pass_the_env_file_explicitly() {
        let dir = std::env::temp_dir().join(format!(
            "gisco_envfile_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".env"), "A=1\n").unwrap();

        let args = compose_args(
            &dir,
            Path::new("/home/user/stacks/demo"),
            "compose.yml",
            &["up"],
        );
        assert_eq!(args[1], "--project-directory");
        assert_eq!(args[3], "--env-file");
        assert!(args[4].ends_with(".env"));

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn test_parse_config_volumes_resolves_names_and_externals() {
        // The shape `docker compose config --format json` emits: `name` is
        // already resolved by Compose (project prefix, `name:` override, or
        // `.env` interpolation).
        let json = r#"{
            "name": "demo",
            "services": {},
            "volumes": {
                "data": { "name": "demo_data" },
                "backup": { "name": "backup-vol" },
                "shared": { "name": "shared", "external": true }
            }
        }"#;
        let parsed = parse_config_volumes(json).unwrap();
        assert_eq!(parsed.project.as_deref(), Some("demo"));
        assert_eq!(
            parsed.volumes,
            vec![
                DeclaredVolume {
                    name: "backup-vol".into(),
                    external: false
                },
                DeclaredVolume {
                    name: "demo_data".into(),
                    external: false
                },
                DeclaredVolume {
                    name: "shared".into(),
                    external: true
                },
            ]
        );
    }

    #[test]
    fn test_parse_config_volumes_without_a_volumes_section() {
        let parsed = parse_config_volumes(r#"{"name": "demo", "services": {}}"#).unwrap();
        assert_eq!(parsed.project.as_deref(), Some("demo"));
        assert!(parsed.volumes.is_empty());
    }

    #[test]
    fn test_parse_config_volumes_rejects_unparsable_output() {
        // Cleanup is skipped rather than guessed at when the output cannot be
        // read, so a failure here must not look like "no volumes declared".
        assert!(parse_config_volumes("not json").is_none());
    }
}
