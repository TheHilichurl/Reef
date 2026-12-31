use desktop_app::ide_launcher;

use agent_engine::recipes::{discover_recipes, RecipeSpec};
use agent_engine::scheduler::SchedulerRegistry;
use agent_engine::{AgentEngine, AgentEvent, AgentRunRequest};
use harness_core::job_store::gc::JobGc;
use harness_core::job_store::JobPackager;
use harness_core::config::{
    ApiProviderEndpoint, ApiWireProtocol, AuthScheme, CacheMode, ConfigManager,
};
use harness_core::crud;
use harness_core::lock::FileLockManager;
use llm_client::discovery::{
    auto_assign_roles, discover_models, find_preset, probe_model_cache,
};
use llm_client::providers::KeyPool;
use llm_client::tool_registry::AgentMode;
use llm_client::vault::CredentialVault;
use mcp_server::{
    run_mcp_jsonrpc_loop, McpServerContext, DEFAULT_REEF_MCP_PIPE_NAME,
};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::BufReader;
use tokio_util::sync::CancellationToken;

fn parse_flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        if a == name {
            return iter.next().map(String::as_str);
        }
        if let Some(rest) = a.strip_prefix(&format!("{name}=")) {
            return Some(rest);
        }
    }
    None
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

async fn cmd_auth(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let vault = CredentialVault::default_location();
    let sub = args.first().map(String::as_str).unwrap_or("list");
    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");

    match sub {
        "list" => {
            let entries = vault.list_masked()?;
            let out: Vec<_> = entries
                .into_iter()
                .map(|(id, masked)| serde_json::json!({ "key_id": id, "masked": masked }))
                .collect();
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "vault_path": vault.path(),
                    "keys": out,
                }))?
            );
        }
        "remove" | "delete" => {
            let Some(key_id) = args.get(1) else {
                return Err("Usage: reef auth remove <key_id>".into());
            };
            let removed = vault.delete(key_id)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "key_id": key_id,
                    "removed": removed,
                }))?
            );
        }
        "add" => {
            let preset_name = parse_flag(args, "--preset").unwrap_or("meoai");
            let preset = find_preset(preset_name);
            let ep_id = parse_flag(args, "--id")
                .map(str::to_string)
                .or_else(|| preset.as_ref().map(|p| p.id.to_string()))
                .unwrap_or_else(|| preset_name.to_ascii_lowercase());
            let base_url = parse_flag(args, "--url")
                .map(str::to_string)
                .or_else(|| preset.as_ref().map(|p| p.base_url.to_string()))
                .ok_or("Missing --url for custom gateway")?;
            let protocol = match parse_flag(args, "--protocol") {
                Some("openai") | Some("open_ai_compat") => ApiWireProtocol::OpenAiCompat,
                Some("anthropic") | Some("anthropic_messages") => ApiWireProtocol::AnthropicMessages,
                Some("gemini") | Some("gemini_generate") => ApiWireProtocol::GeminiGenerate,
                _ => preset
                    .as_ref()
                    .map(|p| p.preferred_protocol)
                    .unwrap_or(ApiWireProtocol::OpenAiCompat),
            };
            let auth_scheme = match protocol {
                ApiWireProtocol::AnthropicMessages => AuthScheme::XApiKey,
                ApiWireProtocol::GeminiGenerate => AuthScheme::QueryParam,
                ApiWireProtocol::OpenAiCompat => AuthScheme::Bearer,
            };

            let raw_key = if let Some(env_var) = parse_flag(args, "--key-env") {
                std::env::var(env_var)
                    .map_err(|_| format!("Environment variable '{env_var}' is not set"))?
            } else if has_flag(args, "--stdin") {
                let mut buf = String::new();
                std::io::stdin().read_to_string(&mut buf)?;
                buf
            } else {
                return Err(
                    "Supply API key securely via --stdin or --key-env <VAR> (never pass raw keys in argv)"
                        .into(),
                );
            };
            let clean_key = raw_key.trim().to_string();
            if clean_key.is_empty() {
                return Err("API key is empty".into());
            }

            let masked = vault.set(&ep_id, &clean_key)?;

            // Auto-discover available models from GET {base_url}/models
            let discovered = match discover_models(&base_url, &clean_key, auth_scheme).await {
                Ok(v) => v,
                Err(_) => discover_models(&base_url, &clean_key, AuthScheme::Bearer)
                    .await
                    .unwrap_or_default(),
            };

            let roles = auto_assign_roles(&discovered);
            let cfg_mgr = ConfigManager::load(&sys_toml, &prov_toml)?;
            let mut runtime = cfg_mgr.get();

            let model_ids: Vec<String> = discovered.iter().map(|m| m.id.clone()).collect();
            let default_model = roles
                .as_ref()
                .map(|r| r.lead_model.clone())
                .or_else(|| model_ids.first().cloned())
                .unwrap_or_else(|| "deepseek/deepseek-v4.1-flash-1214".to_string());
            let max_ctx = discovered
                .iter()
                .map(|m| m.context_window)
                .max()
                .unwrap_or_else(|| {
                    preset
                        .as_ref()
                        .map(|p| p.default_context_window)
                        .unwrap_or(200_000)
                });
            let max_out = discovered
                .iter()
                .map(|m| m.max_output_tokens)
                .max()
                .unwrap_or(16_384);

            if let Some(existing) = runtime
                .providers
                .endpoints
                .iter_mut()
                .find(|e| e.id.eq_ignore_ascii_case(&ep_id))
            {
                existing.base_url = base_url.clone();
                existing.protocol = protocol;
                existing.auth_scheme = auth_scheme;
                existing.vault_key_id = Some(ep_id.clone());
                existing.api_key = None; // Never write plaintext key into providers.toml
                existing.enabled = true;
                existing.default_model = default_model.clone();
                existing.models = model_ids.clone();
                existing.discovered_models = discovered.clone();
                existing.context_window = max_ctx;
                existing.max_output_tokens = max_out;
            } else {
                runtime.providers.endpoints.push(ApiProviderEndpoint {
                    id: ep_id.clone(),
                    display_name: preset
                        .as_ref()
                        .map(|p| p.display_name.to_string())
                        .unwrap_or_else(|| ep_id.clone()),
                    protocol,
                    auth_scheme,
                    base_url: base_url.clone(),
                    vault_key_id: Some(ep_id.clone()),
                    api_key_env: preset
                        .as_ref()
                        .map(|p| p.api_key_env.to_string())
                        .unwrap_or_else(|| format!("{}_API_KEY", ep_id.to_ascii_uppercase())),
                    api_key: None,
                    default_model: default_model.clone(),
                    models: model_ids.clone(),
                    discovered_models: discovered.clone(),
                    max_concurrency: 6,
                    priority: 100,
                    enabled: true,
                    prompt_caching: true,
                    cache_mode: CacheMode::Auto,
                    preserve_reasoning_content: true,
                    glm_clear_thinking: None,
                    context_window: max_ctx,
                    max_output_tokens: max_out,
                    ..Default::default()
                });
            }

            if let Some(r) = &roles {
                runtime.system.orchestrator_provider = ep_id.clone();
                runtime.system.orchestrator_model = r.lead_model.clone();
                runtime.system.worker_provider = ep_id.clone();
                runtime.system.worker_model = r.worker_model.clone();
                runtime.system.compaction_provider = ep_id.clone();
                runtime.system.compaction_model = r.compaction_model.clone();
                runtime.system.vision_provider = ep_id.clone();
                runtime.system.vision_model = r.vision_model.clone();
            }

            cfg_mgr.update_and_save(runtime)?;

            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "ok": true,
                    "endpoint_id": ep_id,
                    "base_url": base_url,
                    "protocol": protocol,
                    "masked_key": masked,
                    "discovered_models_count": discovered.len(),
                    "models": discovered,
                    "auto_roles": roles,
                }))?
            );
        }
        other => {
            return Err(format!("Unknown auth subcommand '{other}'. Use: add | list | remove").into());
        }
    }
    Ok(())
}

async fn cmd_models(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let vault = CredentialVault::default_location();
    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");
    let cfg_mgr = ConfigManager::load(&sys_toml, &prov_toml)?;
    let mut runtime = cfg_mgr.get();
    let target_id = args.first().map(String::as_str);

    let mut summary = Vec::new();
    for ep in &mut runtime.providers.endpoints {
        if let Some(want) = target_id {
            if !ep.id.eq_ignore_ascii_case(want) {
                continue;
            }
        } else if !ep.enabled {
            continue;
        }
        let Some(key) = vault.resolve_endpoint_key(ep) else {
            summary.push(serde_json::json!({
                "endpoint_id": ep.id,
                "status": "missing_key",
                "models": ep.discovered_models,
            }));
            continue;
        };
        match discover_models(&ep.base_url, key.expose(), ep.auth_scheme).await {
            Ok(models) => {
                // Preserve previously measured cache modes and per-model effort overrides across refresh
                let prev_modes: std::collections::HashMap<String, (CacheMode, Option<String>)> = ep
                    .discovered_models
                    .iter()
                    .map(|m| (m.id.clone(), (m.measured_cache_mode, m.effort_override.clone())))
                    .collect();
                let mut merged = models;
                for m in &mut merged {
                    if let Some((pm, eff)) = prev_modes.get(&m.id) {
                        m.measured_cache_mode = *pm;
                        m.effort_override = eff.clone();
                    }
                }
                ep.models = merged.iter().map(|m| m.id.clone()).collect();
                ep.discovered_models = merged.clone();
                summary.push(serde_json::json!({
                    "endpoint_id": ep.id,
                    "status": "ok",
                    "protocol": ep.protocol,
                    "count": merged.len(),
                    "models": merged,
                }));
            }
            Err(err) => {
                summary.push(serde_json::json!({
                    "endpoint_id": ep.id,
                    "status": "error",
                    "error": err.to_string(),
                }));
            }
        }
    }
    cfg_mgr.update_and_save(runtime)?;
    println!("{}", serde_json::to_string_pretty(&summary)?);
    Ok(())
}

async fn cmd_probe_cache(
    args: &[String],
    workspace_root: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");
    let cfg_mgr = ConfigManager::load(&sys_toml, &prov_toml)?;
    let mut runtime = cfg_mgr.get();

    let ep_filter = parse_flag(args, "--endpoint")
        .or_else(|| args.first().filter(|s| !s.starts_with("--")).map(String::as_str));
    let model_filter = parse_flag(args, "--model")
        .or_else(|| args.get(1).filter(|s| !s.starts_with("--")).map(String::as_str));

    let mut reports = Vec::new();
    for ep in &mut runtime.providers.endpoints {
        if let Some(want) = ep_filter {
            if !ep.id.eq_ignore_ascii_case(want) {
                continue;
            }
        } else if !ep.enabled {
            continue;
        }
        let target_models: Vec<String> = if let Some(m) = model_filter {
            vec![m.to_string()]
        } else {
            let mut list = Vec::new();
            let lead = runtime.system.orchestrator_model.clone();
            let worker = runtime.system.worker_model.clone();
            if !lead.is_empty() {
                list.push(lead);
            }
            if !worker.is_empty() && !list.contains(&worker) {
                list.push(worker);
            }
            if list.is_empty() {
                list.push(ep.default_model.clone());
            }
            list
        };

        let mut any_native_cache = false;
        for mid in target_models {
            let rep = probe_model_cache(ep, &mid).await?;
            if let Some(dm) = ep
                .discovered_models
                .iter_mut()
                .find(|m| m.id.eq_ignore_ascii_case(&mid))
            {
                dm.measured_cache_mode = rep.detected_cache_mode;
            }
            if rep.detected_cache_mode == CacheMode::NativePrefixCache {
                any_native_cache = true;
            }
            reports.push(rep);
        }
        ep.cache_mode = if any_native_cache {
            CacheMode::NativePrefixCache
        } else {
            CacheMode::NoServerCache
        };
    }

    cfg_mgr.update_and_save(runtime)?;
    println!("{}", serde_json::to_string_pretty(&reports)?);
    Ok(())
}

async fn cmd_run(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let model_override = parse_flag(args, "--model").map(str::to_string);
    let provider_hint = parse_flag(args, "--provider").map(str::to_string);
    let effort_override = parse_flag(args, "--effort").map(str::to_string);
    let max_turns = parse_flag(args, "--max-turns").and_then(|s| s.parse::<u32>().ok());
    let mode = match parse_flag(args, "--mode").unwrap_or("act") {
        "plan" => AgentMode::Plan,
        "pc_ops" | "pc" => AgentMode::PcOps,
        "debug" => AgentMode::Debug,
        "research" => AgentMode::Research,
        _ => AgentMode::Act,
    };
    let target_ws = parse_flag(args, "--workspace")
        .map(PathBuf::from)
        .unwrap_or_else(|| workspace_root.to_path_buf());

    // Collect positional prompt words (skip flag keys and their values)
    let mut prompt_parts = Vec::new();
    let mut skip_next = false;
    for a in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if matches!(
            a.as_str(),
            "--model" | "--provider" | "--effort" | "--max-turns" | "--mode" | "--workspace"
        ) {
            skip_next = true;
            continue;
        }
        if a.starts_with("--") {
            continue;
        }
        prompt_parts.push(a.as_str());
    }
    let prompt = prompt_parts.join(" ");
    if prompt.trim().is_empty() {
        return Err("Usage: reef run [--model ID] [--effort default|off|low|medium|high|max] [--mode act|plan|pc_ops|debug|research] [--max-turns N] [--workspace PATH] \"<task>\"".into());
    }

    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");
    let cfg = ConfigManager::load(&sys_toml, &prov_toml)?;
    let runtime = cfg.get();
    let pool = Arc::new(KeyPool::from_endpoints(runtime.providers.endpoints.clone()));
    let locks = Arc::new(FileLockManager::in_memory());
    let packager = Arc::new(JobPackager::new(&target_ws)?);
    let engine = Arc::new(AgentEngine::new(Arc::clone(&cfg), locks, packager, pool));

    let mut rx = engine.subscribe();
    let printer = tokio::spawn(async move {
        while let Ok(ev) = rx.recv().await {
            match ev {
                AgentEvent::TurnStarted {
                    turn,
                    model,
                    role_tier,
                    effort,
                    ..
                } => eprintln!("[turn {turn} | {role_tier}: {model} | effort={effort}]"),
                AgentEvent::ToolExecuted {
                    label,
                    ok,
                    preview,
                    ..
                } => eprintln!("  [tool ok={ok}] {label}: {preview}"),
                AgentEvent::Compacted {
                    tier,
                    tokens_before,
                    tokens_after,
                    ..
                } => eprintln!("  [compacted tier-{tier}: {tokens_before} -> {tokens_after} tokens]"),
                _ => {}
            }
        }
    });

    let mut req = AgentRunRequest::simple(target_ws, prompt);
    req.model_override = model_override;
    req.provider_hint = provider_hint;
    req.reasoning_effort = effort_override;
    req.max_turns = max_turns;
    req.agent_mode = mode;

    let res = engine.run(req, CancellationToken::new()).await?;
    printer.abort();

    let cache_pct = if res.envelope.usage.input_tokens > 0 {
        (res.envelope.usage.cached_input_tokens as f64 / res.envelope.usage.input_tokens as f64)
            * 100.0
    } else {
        0.0
    };
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "job_id": res.envelope.job_id,
            "status": res.envelope.status,
            "model": res.envelope.executed_model,
            "turns": res.envelope.tool_turns,
            "cache_mode": res.cache_mode,
            "compaction_ceiling": res.compaction_ceiling,
            "compactions_performed": res.compactions_performed,
            "applied_files": res.envelope.applied_files,
            "backup_id": res.envelope.backup_id,
            "usage": res.envelope.usage,
            "cache_hit_pct": (cache_pct * 10.0).round() / 10.0,
            "final_text": res.final_text,
        }))?
    );
    Ok(())
}

async fn cmd_recipe(
    args: &[String],
    workspace_root: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let sub = args.first().map(String::as_str).unwrap_or("list");
    match sub {
        "list" => {
            let list: Vec<_> = discover_recipes(workspace_root)
                .into_iter()
                .map(|(p, r)| {
                    serde_json::json!({
                        "path": p,
                        "title": r.title,
                        "description": r.description,
                        "mode": r.mode,
                    })
                })
                .collect();
            println!("{}", serde_json::to_string_pretty(&list)?);
        }
        "run" => {
            let Some(file) = args.get(1) else {
                return Err("Usage: reef recipe run <file.yaml> [key=val ...]".into());
            };
            let spec = RecipeSpec::load(file)?;
            let mut params = BTreeMap::new();
            for kv in args.iter().skip(2) {
                if let Some((k, v)) = kv.split_once('=') {
                    params.insert(k.to_string(), v.to_string());
                }
            }
            let rendered = spec.render_prompt(&params)?;
            let mut run_args = vec![rendered];
            if let Some(m) = spec.model {
                run_args.push("--model".into());
                run_args.push(m);
            }
            if let Some(md) = spec.mode {
                run_args.push("--mode".into());
                run_args.push(md);
            }
            if let Some(mt) = spec.max_turns {
                run_args.push("--max-turns".into());
                run_args.push(mt.to_string());
            }
            cmd_run(&run_args, workspace_root).await?;
        }
        other => return Err(format!("Unknown recipe subcommand '{other}'. Use: list | run").into()),
    }
    Ok(())
}

fn cmd_schedule(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let reg = SchedulerRegistry::for_workspace(workspace_root);
    let sub = args.first().map(String::as_str).unwrap_or("list");
    match sub {
        "list" => println!("{}", serde_json::to_string_pretty(&reg.list())?),
        "add-cron" => {
            let name = parse_flag(args, "--name").unwrap_or("scheduled-job");
            let cron = parse_flag(args, "--cron").ok_or("Missing --cron \"m h dom mon dow\"")?;
            let prompt = parse_flag(args, "--prompt").ok_or("Missing --prompt \"...\"")?;
            let max_i = parse_flag(args, "--max").and_then(|s| s.parse::<u32>().ok());
            let job = reg.add_cron(name, cron, prompt, max_i)?;
            println!("{}", serde_json::to_string_pretty(&job)?);
        }
        "add-watch" => {
            let name = parse_flag(args, "--name").unwrap_or("file-watcher");
            let watch_path = parse_flag(args, "--path").ok_or("Missing --path <file_or_dir>")?;
            let prompt = parse_flag(args, "--prompt").ok_or("Missing --prompt \"...\"")?;
            let max_i = parse_flag(args, "--max").and_then(|s| s.parse::<u32>().ok());
            let job = reg.add_file_watch(name, watch_path, prompt, max_i)?;
            println!("{}", serde_json::to_string_pretty(&job)?);
        }
        "remove" => {
            let id = args.get(1).ok_or("Missing schedule id")?;
            let ok = reg.remove(id)?;
            println!("{}", serde_json::json!({ "id": id, "removed": ok }));
        }
        other => {
            return Err(format!(
                "Unknown schedule subcommand '{other}'. Use: list | add-cron | add-watch | remove"
            )
            .into())
        }
    }
    Ok(())
}

async fn build_mcp_context(
    workspace_root: &Path,
) -> Result<
    (
        Arc<McpServerContext>,
        Arc<JobPackager>,
        Arc<FileLockManager>,
        Arc<ConfigManager>,
    ),
    Box<dyn std::error::Error>,
> {
    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");
    let cfg = ConfigManager::load(&sys_toml, &prov_toml)?;
    let _ = cfg.start_hot_reload();
    let runtime = cfg.get();
    let pool = Arc::new(KeyPool::from_endpoints(runtime.providers.endpoints.clone()));
    let locks = Arc::new(FileLockManager::with_persistence(
        workspace_root
            .join(".reef")
            .join("locks")
            .join("locks.json"),
    )?);
    let packager = Arc::new(JobPackager::new(workspace_root)?);
    let engine = Arc::new(AgentEngine::new(
        Arc::clone(&cfg),
        Arc::clone(&locks),
        Arc::clone(&packager),
        pool,
    ));
    let ctx = McpServerContext::new(Arc::clone(&cfg), workspace_root.to_path_buf(), engine);
    Ok((ctx, packager, locks, cfg))
}

async fn cmd_mcp_stdio(workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let (ctx, packager, locks, cfg) = build_mcp_context(workspace_root).await?;
    let gc = JobGc::spawn_gc_task(packager, locks, cfg);
    let stdin = BufReader::new(tokio::io::stdin());
    let stdout = tokio::io::stdout();
    run_mcp_jsonrpc_loop(ctx, stdin, stdout).await?;
    gc.abort();
    Ok(())
}

async fn cmd_daemon(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let pipe_name = parse_flag(args, "--pipe")
        .map(str::to_string)
        .or_else(|| std::env::var("REEF_MCP_PIPE").ok())
        .unwrap_or_else(|| DEFAULT_REEF_MCP_PIPE_NAME.to_string());
    let (ctx, packager, locks, cfg) = build_mcp_context(workspace_root).await?;
    let gc = JobGc::spawn_gc_task(packager, locks, cfg);

    // Background Cron & One-Shot Scheduler loop (checks every 20s)
    let sched_ws = workspace_root.to_path_buf();
    let sched_ctx = Arc::clone(&ctx);
    let sched_task = tokio::spawn(async move {
        let reg = SchedulerRegistry::for_workspace(&sched_ws);
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            if let Ok(due) = reg.poll_due(chrono::Utc::now()) {
                for job in due {
                    let eng = sched_ctx.current_engine().await;
                    let mut req = AgentRunRequest::simple(sched_ws.clone(), job.prompt.clone());
                    req.max_turns = Some(sched_ctx.config.get().system.max_schedule_turns.max(4));
                    let _ = eng.run(req, CancellationToken::new()).await;
                }
            }
        }
    });

    #[cfg(windows)]
    let pipe_handle = mcp_server::start_mcp_named_pipe_server(Arc::clone(&ctx), &pipe_name).await?;

    eprintln!(
        "Reef Daemon v{} listening on {}",
        harness_core::APP_VERSION,
        pipe_name
    );
    let _ = tokio::signal::ctrl_c().await;

    #[cfg(windows)]
    pipe_handle.abort();
    sched_task.abort();
    gc.abort();
    Ok(())
}

fn cmd_effort(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let sys_toml = workspace_root.join("config").join("system.toml");
    let prov_toml = workspace_root.join("config").join("providers.toml");
    let cfg = ConfigManager::load(&sys_toml, &prov_toml)?;
    let mut runtime = cfg.get();
    let sub = args.first().map(String::as_str).unwrap_or("list");
    match sub {
        "list" => {
            let mut rows = Vec::new();
            for ep in &runtime.providers.endpoints {
                if !ep.enabled {
                    continue;
                }
                for m in &ep.discovered_models {
                    rows.push(serde_json::json!({
                        "endpoint": ep.id,
                        "model_id": m.id,
                        "name": m.name,
                        "effort": m.effort_override.as_deref().unwrap_or("default"),
                    }));
                }
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "orchestrator_effort": runtime.system.orchestrator_effort,
                    "worker_effort": runtime.system.worker_effort,
                    "models": rows,
                }))?
            );
        }
        "set" => {
            let model_id = args
                .get(1)
                .ok_or("Usage: reef effort set <model_id|lead|worker> <default|off|low|medium|high|max>")?;
            let raw_lvl = args
                .get(2)
                .ok_or("Missing effort level: default | off | low | medium | high | max")?;
            let lvl = harness_core::config::EffortLevel::parse_str(raw_lvl);
            let norm = lvl.as_str().to_string();
            let mut updated = false;
            if model_id.eq_ignore_ascii_case("lead") || model_id.eq_ignore_ascii_case("orchestrator") {
                runtime.system.orchestrator_effort = norm.clone();
                updated = true;
            } else if model_id.eq_ignore_ascii_case("worker") {
                runtime.system.worker_effort = norm.clone();
                updated = true;
            } else {
                for ep in &mut runtime.providers.endpoints {
                    for m in &mut ep.discovered_models {
                        if m.id.eq_ignore_ascii_case(model_id) {
                            m.effort_override = if lvl.is_default() { None } else { Some(norm.clone()) };
                            updated = true;
                        }
                    }
                }
            }
            if !updated {
                return Err(format!("Model '{model_id}' not found in discovered models").into());
            }
            cfg.update_and_save(runtime)?;
            println!("{}", serde_json::json!({ "ok": true, "target": model_id, "effort": norm }));
        }
        other => return Err(format!("Unknown effort subcommand '{other}'. Use: list | set").into()),
    }
    Ok(())
}

fn cmd_tray(workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe()?.to_string_lossy().to_string();
        let ws = workspace_root.to_string_lossy().to_string();
        let ico_path = workspace_root.join("ide-runtime").join("data").join("reef-app.ico");
        let ico_fallback = workspace_root.join("assets").join("reef-icon.ico");
        let ico_use = if ico_path.is_file() { ico_path } else { ico_fallback };
        let ico_str = ico_use.to_string_lossy().to_string();
        let ps = format!(
            r#"Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path '{ico}') {{ $icon.Icon = New-Object System.Drawing.Icon('{ico}') }} else {{ $icon.Icon = [System.Drawing.SystemIcons]::Application }}
$icon.Text = "Reef & API Daemon"
$icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miIde = $menu.Items.Add("Open Reef")
$miIde.Add_Click({{ Start-Process -FilePath '{exe}' -ArgumentList 'ide', '"{ws}"' -WindowStyle Hidden }})
$miCfg = $menu.Items.Add("Open Config Folder")
$miCfg.Add_Click({{ Start-Process explorer.exe '"{ws}\config"' }})
$miQuit = $menu.Items.Add("Exit Tray")
$miQuit.Add_Click({{ $icon.Visible = $false; [System.Windows.Forms.Application]::Exit() }})
$icon.ContextMenuStrip = $menu
[System.Windows.Forms.Application]::Run()"#,
            ico = ico_str.replace('\'', "''"),
            exe = exe.replace('\'', "''"),
            ws = ws.replace('\'', "''"),
        );
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps])
            .creation_flags(0x0800_0000)
            .spawn()?;
        println!("{}", serde_json::json!({ "ok": true, "tray": "started" }));
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = workspace_root;
        Err("System tray host is Windows-only".into())
    }
}

fn cmd_launch_ide(args: &[String], workspace_root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let install_root = ide_launcher::detect_install_root(workspace_root);
    let target_ws = args
        .first()
        .filter(|s| !s.starts_with("--"))
        .map(PathBuf::from);
    let rep = ide_launcher::launch_reef_ide_with_options(&install_root, target_ws.as_deref(), None)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::NotFound, e))?;
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "ok": true,
            "pid": rep.pid,
            "host_binary": rep.host_binary,
            "user_data_dir": rep.user_data_dir,
            "extensions_dir": rep.extensions_dir,
            "workspace": rep.target_workspace,
        }))?
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .try_init();

    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let workspace_root = parse_flag(&args, "--workspace")
        .map(PathBuf::from)
        .or_else(|| std::env::var("REEF_WORKSPACE").ok().map(PathBuf::from))
        .unwrap_or_else(|| ide_launcher::detect_install_root(&cwd));

    match args.get(1).map(String::as_str).unwrap_or("health") {
        "--version" | "-V" | "version" => {
            println!("{} ({})", harness_core::APP_WINDOW_TITLE, harness_core::APP_VERSION);
        }
        "auth" => {
            cmd_auth(&args[2..], &workspace_root).await?;
        }
        "models" => {
            cmd_models(&args[2..], &workspace_root).await?;
        }
        "probe-cache" => {
            cmd_probe_cache(&args[2..], &workspace_root).await?;
        }
        "effort" => {
            cmd_effort(&args[2..], &workspace_root)?;
        }
        "tray" => {
            cmd_tray(&workspace_root)?;
        }
        "run" => {
            cmd_run(&args[2..], &workspace_root).await?;
        }
        "recipe" => {
            cmd_recipe(&args[2..], &workspace_root).await?;
        }
        "schedule" => {
            cmd_schedule(&args[2..], &workspace_root)?;
        }
        "mcp-stdio" | "--mcp-stdio" => {
            cmd_mcp_stdio(&workspace_root).await?;
        }
        "daemon" | "--background" => {
            cmd_daemon(&args[2..], &workspace_root).await?;
        }
        "ide" | "launch-ide" => {
            cmd_launch_ide(&args[2..], &workspace_root)?;
        }
        "health" => {
            let vault = CredentialVault::default_location();
            let sys_toml = workspace_root.join("config").join("system.toml");
            let prov_toml = workspace_root.join("config").join("providers.toml");
            let cfg = ConfigManager::load(&sys_toml, &prov_toml)?;
            let runtime = cfg.get();
            let pool = Arc::new(KeyPool::from_endpoints(runtime.providers.endpoints.clone()));
            let locks = Arc::new(FileLockManager::in_memory());
            let packager = Arc::new(JobPackager::new(&workspace_root)?);
            let engine = AgentEngine::new(Arc::clone(&cfg), locks, packager, Arc::clone(&pool));
            let mut report = crud::tool_health(&workspace_root);
            if let Some(obj) = report.as_object_mut() {
                obj.insert(
                    "app_version".into(),
                    serde_json::json!(harness_core::APP_VERSION),
                );
                obj.insert(
                    "enabled_endpoints".into(),
                    serde_json::json!(engine.pool.endpoint_count()),
                );
                let ep_summary: Vec<_> = runtime
                    .providers
                    .endpoints
                    .iter()
                    .map(|e| {
                        let resolved = vault.resolve_endpoint_key(e);
                        serde_json::json!({
                            "id": e.id,
                            "protocol": e.protocol,
                            "default_model": e.default_model,
                            "enabled": e.enabled,
                            "key_configured": resolved.is_some(),
                            "masked_key": resolved.map(|s| s.masked()),
                            "cache_mode": e.cache_mode,
                            "discovered_models": e.discovered_models.len(),
                            "max_concurrency": e.max_concurrency,
                        })
                    })
                    .collect();
                obj.insert("endpoints".into(), serde_json::json!(ep_summary));
            }
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        other => {
            eprintln!(
                "Unknown subcommand '{other}'. Supported: health | version | auth | models | probe-cache | effort | run | recipe | schedule | mcp-stdio | daemon | ide | tray"
            );
            std::process::exit(2);
        }
    }
    Ok(())
}
