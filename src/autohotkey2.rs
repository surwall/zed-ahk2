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
    self as zed,
    serde_json,
    settings::LspSettings,
    DebugAdapterBinary, DebugConfig, DebugRequest, DebugScenario, DebugTaskDefinition,
    LanguageServerId, LaunchRequest, Result, StartDebuggingRequestArguments,
    StartDebuggingRequestArgumentsRequest,
};

/// Must match the language server id in `extension.toml`.
const SERVER_ID: &str = "ahk2-lsp";
/// Must match the debug adapter key in `extension.toml` and the `debuggers`
/// entry in `languages/autohotkey2/config.toml`.
const DEBUG_ADAPTER_ID: &str = "ahk2-debug";
/// Bundled DAP adapter entry point, relative to the extension's working
/// directory. Zed runs extensions with cwd pointing at a runtime `work` dir
/// (see NOTES.md §10), so the bundle is materialized there on first use.
const DEBUG_ADAPTER_ENTRY: &str = "debugger/dist/server.js";
/// The debug adapter bundle, embedded into the wasm. Kept in sync with
/// `debugger/dist/server.js` via `include_bytes!` dependency tracking, so
/// rebuilding the extension after `node scripts/build-debugger.mjs` picks up
/// changes automatically.
const DEBUG_ADAPTER_BUNDLE: &[u8] = include_bytes!("../debugger/dist/server.js");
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

    /// The interpreter path handed to the debug adapter via
    /// `AHK2_INTERPRETER_PATH`, resolved from the same settings the LSP uses.
    fn interpreter_path(&self, worktree: &zed::Worktree) -> String {
        self.config(worktree)
            .get("InterpreterPath")
            .and_then(|path| path.as_str())
            .unwrap_or(DEFAULT_INTERPRETER_PATH)
            .to_string()
    }

    /// The absolute path to the debug adapter script, writing the embedded
    /// bundle into the extension's working directory on first use.
    fn ensure_debug_adapter(&self) -> Result<String> {
        let entry = env::current_dir()
            .map_err(|err| {
                format!("failed to resolve the extension working directory: {err}")
            })?
            .join(DEBUG_ADAPTER_ENTRY);

        let stale = fs::metadata(&entry)
            .map(|meta| meta.len() != DEBUG_ADAPTER_BUNDLE.len() as u64)
            .unwrap_or(true);
        if stale {
            if let Some(parent) = entry.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    format!("failed to create {}: {err}", parent.display())
                })?;
            }
            fs::write(&entry, DEBUG_ADAPTER_BUNDLE).map_err(|err| {
                format!("failed to write {}: {err}", entry.display())
            })?;
        }

        Ok(entry.to_string_lossy().to_string())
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

    fn get_dap_binary(
        &mut self,
        adapter_name: String,
        config: DebugTaskDefinition,
        _user_provided_debug_adapter_path: Option<String>,
        worktree: &zed::Worktree,
    ) -> Result<DebugAdapterBinary> {
        if adapter_name != DEBUG_ADAPTER_ID {
            return Err(format!("unknown debug adapter: {adapter_name}"));
        }

        let entry = self.ensure_debug_adapter()?;

        Ok(DebugAdapterBinary {
            command: Some(zed::node_binary_path()?),
            arguments: vec![entry],
            // The adapter reads this to find AutoHotkey.exe; the launch config's
            // `runtime`/`runtime_v2` fields override it.
            envs: vec![(
                "AHK2_INTERPRETER_PATH".to_string(),
                self.interpreter_path(worktree),
            )],
            cwd: None,
            connection: None,
            request_args: StartDebuggingRequestArguments {
                configuration: config.config.clone(),
                request: request_kind_from_str(&config.config)?,
            },
        })
    }

    fn dap_request_kind(
        &mut self,
        adapter_name: String,
        config: serde_json::Value,
    ) -> Result<StartDebuggingRequestArgumentsRequest> {
        if adapter_name != DEBUG_ADAPTER_ID {
            return Err(format!("unknown debug adapter: {adapter_name}"));
        }
        request_kind(&config)
    }

    fn dap_config_to_scenario(&mut self, config: DebugConfig) -> Result<DebugScenario> {
        if config.adapter != DEBUG_ADAPTER_ID {
            return Err(format!("unknown debug adapter: {}", config.adapter));
        }

        let (request, program, args, envs, cwd) = match config.request {
            DebugRequest::Launch(LaunchRequest {
                program,
                args,
                envs,
                cwd,
            }) => ("launch", program, args, envs, cwd),
            DebugRequest::Attach(_) => {
                return Err(
                    "attaching to a running AutoHotkey process is not supported yet".into(),
                );
            }
        };

        let mut json = serde_json::json!({
            "type": "autohotkey",
            "request": request,
            "program": program,
            "stopOnEntry": config.stop_on_entry.unwrap_or(false),
        });
        if !args.is_empty() {
            json["args"] = serde_json::json!(args);
        }
        if !envs.is_empty() {
            json["env"] = serde_json::Value::Object(
                envs.into_iter()
                    .map(|(key, value)| (key, serde_json::Value::String(value)))
                    .collect(),
            );
        }
        if let Some(cwd) = cwd {
            json["cwd"] = serde_json::json!(cwd);
        }

        Ok(DebugScenario {
            label: config.label,
            adapter: config.adapter,
            build: None,
            config: json.to_string(),
            tcp_connection: None,
        })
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

/// Determines whether a debug configuration launches a new process or attaches
/// to an existing one, from the adapter config's `request` field.
fn request_kind(config: &serde_json::Value) -> Result<StartDebuggingRequestArgumentsRequest> {
    match config.get("request").and_then(|request| request.as_str()) {
        Some("launch") => Ok(StartDebuggingRequestArgumentsRequest::Launch),
        Some("attach") => Ok(StartDebuggingRequestArgumentsRequest::Attach),
        _ => Err(
            "the debug configuration must set \"request\" to \"launch\" or \"attach\"".into(),
        ),
    }
}

/// Same as [`request_kind`], for a JSON-encoded configuration string.
fn request_kind_from_str(config: &str) -> Result<StartDebuggingRequestArgumentsRequest> {
    let value = serde_json::from_str(config)
        .map_err(|err| format!("invalid debug configuration: {err}"))?;
    request_kind(&value)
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
