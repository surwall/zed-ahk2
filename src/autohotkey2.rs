//! Zed extension providing AutoHotkey v2 language support.
//!
//! Syntax highlighting comes from a tree-sitter grammar declared in
//! `extension.toml`. Language intelligence comes from thqby's
//! `vscode-autohotkey2-lsp`, which is not published to npm, so we download the
//! release `.vsix` (a zip) and run the bundled Node server over stdio.
//!
//! See `NOTES.md` for why this works and which parts are still unverified.

use std::env;
use std::fs;

use zed_extension_api::{
    self as zed, serde_json, settings::LspSettings, LanguageServerId, Result,
};

/// Must match the language server id in `extension.toml`.
const SERVER_ID: &str = "ahk2-lsp";
const SERVER_REPO: &str = "thqby/vscode-autohotkey2-lsp";
/// Directory the `.vsix` is unpacked into; the release version is appended.
const SERVER_DIR_PREFIX: &str = "ahk2-lsp";
/// Entry point inside the unpacked `.vsix`.
///
/// The server resolves its own `syntaxes/` directory relative to this file, so
/// it must be run from where it was unpacked. See `NOTES.md` §2.
const SERVER_ENTRY: &str = "extension/server/dist/server.js";
/// Default AutoHotkey v2 install location, used as the server's interpreter.
///
/// Without this the server defaults to an empty path and immediately reports
/// that no interpreter is configured.
const DEFAULT_INTERPRETER_PATH: &str = "C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe";

struct AutohotkeyExtension {
    /// Path to `server.js`, cached so we hit the GitHub API once per session.
    server_script: Option<String>,
}

impl AutohotkeyExtension {
    /// Returns the path to `server.js`, downloading the release `.vsix` first if
    /// it is not already on disk.
    fn server_script(&mut self, language_server_id: &LanguageServerId) -> Result<String> {
        if let Some(script) = &self.server_script {
            if is_file(script) {
                return Ok(script.clone());
            }
        }

        zed::set_language_server_installation_status(
            language_server_id,
            &zed::LanguageServerInstallationStatus::CheckingForUpdate,
        );

        let release = zed::latest_github_release(
            SERVER_REPO,
            zed::GithubReleaseOptions {
                require_assets: true,
                pre_release: false,
            },
        )?;
        let version = release.version.trim_start_matches('v');
        let asset = release
            .assets
            .iter()
            .find(|asset| asset.name.ends_with(".vsix"))
            .ok_or_else(|| format!("no .vsix asset in {SERVER_REPO} release {version}"))?;

        let version_dir = format!("{SERVER_DIR_PREFIX}-{version}");
        let script = format!("{version_dir}/{SERVER_ENTRY}");

        if !is_file(&script) {
            zed::set_language_server_installation_status(
                language_server_id,
                &zed::LanguageServerInstallationStatus::Downloading,
            );
            zed::download_file(
                &asset.download_url,
                &version_dir,
                zed::DownloadedFileType::Zip,
            )
            .map_err(|err| format!("failed to download {}: {err}", asset.name))?;

            if !is_file(&script) {
                return Err(format!("{} does not contain {SERVER_ENTRY}", asset.name));
            }
            remove_other_versions(&version_dir);
        }

        self.server_script = Some(script.clone());
        Ok(script)
    }

    /// The server's `LSConfig`: our defaults merged with the user's
    /// `lsp.ahk2-lsp.initialization_options`.
    ///
    /// Keys are the VS Code settings of thqby's extension with the
    /// `AutoHotkey2.` prefix stripped. See `NOTES.md` §3.
    fn config(&self, worktree: &zed::Worktree) -> serde_json::Value {
        let mut config = serde_json::json!({
            "locale": "en-us",
            "InterpreterPath": DEFAULT_INTERPRETER_PATH,
        });

        if let Some(user_config) = LspSettings::for_worktree(SERVER_ID, worktree)
            .ok()
            .and_then(|settings| settings.initialization_options)
        {
            merge(&mut config, user_config);
        }

        config
    }
}

impl zed::Extension for AutohotkeyExtension {
    fn new() -> Self {
        Self {
            server_script: None,
        }
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let binary = LspSettings::for_worktree(SERVER_ID, worktree)
            .ok()
            .and_then(|settings| settings.binary);

        // An explicit `lsp.ahk2-lsp.binary.path` wins, so that a locally built
        // or system-installed server can be used instead of the release build.
        if let Some(path) = binary.as_ref().and_then(|binary| binary.path.clone()) {
            return Ok(zed::Command {
                command: path,
                args: binary
                    .and_then(|binary| binary.arguments)
                    .unwrap_or_else(|| vec!["--stdio".to_string()]),
                env: Vec::new(),
            });
        }

        let script = self.server_script(language_server_id)?;
        let script = env::current_dir()
            .map_err(|err| format!("failed to resolve the extension directory: {err}"))?
            .join(&script);

        Ok(zed::Command {
            command: zed::node_binary_path()?,
            args: vec![
                script.to_string_lossy().to_string(),
                "--stdio".to_string(),
            ],
            env: Vec::new(),
        })
    }

    fn language_server_initialization_options(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(Some(self.config(worktree)))
    }

    fn language_server_workspace_configuration(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        let config = self.config(worktree);

        // Sent both flat and nested under the VS Code section name, because the
        // server accepts either and we do not rely on how Zed answers a
        // `workspace/configuration` request. See `NOTES.md` §3.
        let mut settings = config.clone();
        if let Some(object) = settings.as_object_mut() {
            object.insert("AutoHotkey2".to_string(), config);
        }

        Ok(Some(settings))
    }
}

zed::register_extension!(AutohotkeyExtension);

fn is_file(path: &str) -> bool {
    fs::metadata(path).map_or(false, |stat| stat.is_file())
}

/// Deletes previously downloaded server versions.
fn remove_other_versions(keep: &str) {
    let Ok(entries) = fs::read_dir(".") else {
        return;
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name != keep && name.starts_with(SERVER_DIR_PREFIX) {
            fs::remove_dir_all(entry.path()).ok();
        }
    }
}

/// Recursively overlays `overlay` onto `base`, so users can override a single
/// nested key without restating the whole object.
fn merge(base: &mut serde_json::Value, overlay: serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base), serde_json::Value::Object(overlay)) => {
            for (key, value) in overlay {
                merge(base.entry(key).or_insert(serde_json::Value::Null), value);
            }
        }
        (base, overlay) => *base = overlay,
    }
}
