//! Persistent Background Browser Agent for Reef IDE.
//! Runs an isolated headless Chromium/Edge/Chrome Playwright worker over stdin/stdout JSON-lines
//! so the agent can navigate JS-rendered web apps, inspect numbered DOM/interactive elements (`[e1]`),
//! click/type/scroll, capture console/network errors, and take screenshots WITHOUT touching the user's
//! real mouse or keyboard.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{Duration, Instant};

pub const BROWSER_IDLE_TTL_SECS: u64 = 300;

const BROWSER_WORKER_PY: &str = r#"
import sys, json, os, traceback
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
sys.stderr.reconfigure(encoding='utf-8', line_buffering=True)

pw = None
browser = None
context = None
page = None
console_logs = []
net_errors = []

def ensure_page(viewport_w=1280, viewport_h=800, headless=True):
    global pw, browser, context, page
    if page is not None:
        return page
    pw = sync_playwright().start()
    launch_err = None
    # Try Playwright bundled Chromium first, then system Edge/Chrome channels
    for kwargs in [
        {"headless": headless},
        {"headless": headless, "channel": "msedge"},
        {"headless": headless, "channel": "chrome"},
    ]:
        try:
            browser = pw.chromium.launch(**kwargs)
            break
        except Exception as e:
            launch_err = e
    if browser is None:
        raise RuntimeError(f"Could not launch Chromium/Edge/Chrome via Playwright: {launch_err}")
    context = browser.new_context(viewport={"width": int(viewport_w), "height": int(viewport_h)})
    page = context.new_page()
    page.set_default_timeout(15000)

    def on_console(msg):
        console_logs.append({"type": msg.type, "text": msg.text[:500]})
        if len(console_logs) > 200:
            del console_logs[:50]

    def on_pageerror(err):
        console_logs.append({"type": "pageerror", "text": str(err)[:500]})

    def on_response(resp):
        try:
            if resp.status >= 400:
                net_errors.append({"status": resp.status, "url": resp.url[:300]})
                if len(net_errors) > 100:
                    del net_errors[:25]
        except Exception:
            pass

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)
    page.on("response", on_response)
    return page

def shutdown():
    global pw, browser, context, page
    try:
        if context: context.close()
    except Exception:
        pass
    try:
        if browser: browser.close()
    except Exception:
        pass
    try:
        if pw: pw.stop()
    except Exception:
        pass
    page = None
    context = None
    browser = None
    pw = None

SNAPSHOT_JS = """
(maxEls) => {
  document.querySelectorAll('[data-reef-ref]').forEach(el => el.removeAttribute('data-reef-ref'));
  const sel = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="tab"], [contenteditable="true"]';
  const nodes = Array.from(document.querySelectorAll(sel));
  const items = [];
  let idx = 1;
  for (const el of nodes) {
    if (items.length >= maxEls) break;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    if (rect.width <= 0 || rect.height <= 0 || style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = 'e' + (idx++);
    el.setAttribute('data-reef-ref', ref);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || '';
    const type = el.getAttribute('type') || '';
    const label = (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.innerText ||
      el.value ||
      el.getAttribute('title') ||
      ''
    ).replace(/\\s+/g, ' ').trim().slice(0, 90);
    const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 120) : '';
    const val = (tag === 'input' || tag === 'textarea' || tag === 'select') ? String(el.value || '').slice(0, 80) : '';
    items.push({ ref, tag, role, type, label, href, val });
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 4500);
  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY),
    scrollHeight: document.documentElement ? document.documentElement.scrollHeight : 0,
    viewportHeight: window.innerHeight,
    elements: items,
    text
  };
}
"""

def resolve_locator(p, req):
    ref = (req.get("ref") or "").strip().lstrip("[").rstrip("]")
    if ref:
        return p.locator(f'[data-reef-ref="{ref}"]').first
    sel = (req.get("selector") or "").strip()
    if sel:
        return p.locator(sel).first
    txt = (req.get("text") or "").strip()
    if txt:
        return p.get_by_text(txt, exact=False).first
    raise ValueError("Must specify 'ref' (e.g. 'e3'), 'selector', or 'text'")

def handle(req):
    action = (req.get("action") or "").strip().lower()
    if action == "close":
        shutdown()
        return {"ok": True, "closed": True}

    if action == "open":
        url = (req.get("url") or "").strip()
        if not url:
            raise ValueError("missing 'url'")
        vw = req.get("viewport_w", 1280)
        vh = req.get("viewport_h", 800)
        headless = req.get("headless", True)
        p = ensure_page(vw, vh, headless)
        wait_until = req.get("wait_until") or "domcontentloaded"
        resp = p.goto(url, wait_until=wait_until, timeout=25000)
        status = resp.status if resp else 200
        snap = p.evaluate(SNAPSHOT_JS, 60)
        return {
            "ok": True,
            "status": status,
            "url": snap["url"],
            "title": snap["title"],
            "elements": snap["elements"],
            "text_preview": snap["text"][:2200],
        }

    p = ensure_page()
    if action == "snapshot":
        max_els = int(req.get("max_elements") or 80)
        include_text = bool(req.get("include_text", True))
        snap = p.evaluate(SNAPSHOT_JS, max_els)
        if not include_text:
            snap["text"] = ""
        snap["ok"] = True
        return snap

    if action == "click":
        loc = resolve_locator(p, req)
        loc.click(timeout=10000)
        try:
            p.wait_for_load_state("domcontentloaded", timeout=3000)
        except Exception:
            pass
        return {"ok": True, "url": p.url, "title": p.title()}

    if action == "type":
        loc = resolve_locator(p, req)
        text = str(req.get("text") or "")
        clear = bool(req.get("clear", True))
        if clear:
            loc.fill(text, timeout=10000)
        else:
            loc.click(timeout=10000)
            loc.type(text, timeout=10000)
        if req.get("press_enter"):
            loc.press("Enter")
            try:
                p.wait_for_load_state("domcontentloaded", timeout=3000)
            except Exception:
                pass
        return {"ok": True, "url": p.url, "title": p.title(), "typed_len": len(text)}

    if action == "press":
        key = str(req.get("key") or "Enter")
        sel = (req.get("selector") or "").strip()
        ref = (req.get("ref") or "").strip().lstrip("[").rstrip("]")
        if ref or sel or (req.get("text") or "").strip():
            loc = resolve_locator(p, req)
            loc.press(key, timeout=10000)
        else:
            p.keyboard.press(key)
        return {"ok": True, "key": key, "url": p.url, "title": p.title()}

    if action == "wait":
        ms = max(10, min(15000, int(req.get("ms") or 300)))
        sel = (req.get("selector") or "").strip()
        if sel:
            p.locator(sel).first.wait_for(state="visible", timeout=ms)
            return {"ok": True, "waited_selector": sel, "url": p.url}
        p.wait_for_timeout(ms)
        return {"ok": True, "waited_ms": ms, "url": p.url}

    if action == "scroll":
        direction = (req.get("direction") or "down").lower()
        amount = int(req.get("amount") or 700)
        if direction == "top":
            p.evaluate("window.scrollTo(0, 0)")
        elif direction == "bottom":
            p.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        elif direction == "up":
            p.evaluate(f"window.scrollBy(0, {-abs(amount)})")
        else:
            p.evaluate(f"window.scrollBy(0, {abs(amount)})")
        pos = p.evaluate("({scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight, viewportHeight: window.innerHeight})")
        pos["ok"] = True
        return pos

    if action == "eval":
        script = str(req.get("script") or "")
        if not script.strip():
            raise ValueError("missing 'script'")
        res = p.evaluate(script)
        return {"ok": True, "result": res}

    if action == "console":
        limit = int(req.get("limit") or 50)
        out = {
            "ok": True,
            "url": p.url,
            "console": console_logs[-limit:],
            "network_errors": net_errors[-limit:],
        }
        if req.get("clear"):
            console_logs.clear()
            net_errors.clear()
        return out

    if action == "screenshot":
        out_path = str(req.get("out_path") or "").strip()
        if not out_path:
            raise ValueError("missing 'out_path'")
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        sel = (req.get("selector") or "").strip()
        if sel:
            p.locator(sel).first.screenshot(path=out_path)
        else:
            p.screenshot(path=out_path, full_page=bool(req.get("full_page", False)))
        return {"ok": True, "path": out_path, "url": p.url, "title": p.title()}

    raise ValueError(f"Unknown browser action: {action}")

for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        res = handle(req)
    except Exception as e:
        res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    sys.stdout.write(json.dumps(res, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()

shutdown()
"#;

struct BrowserWorkerProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    last_used_at: Instant,
}

impl BrowserWorkerProcess {
    fn spawn(workspace_root: &Path) -> Result<Self, String> {
        let script_dir = workspace_root.join("agent-workspace").join("runtime");
        let _ = std::fs::create_dir_all(&script_dir);
        let script_path = script_dir.join("reef_browser_worker.py");
        std::fs::write(&script_path, BROWSER_WORKER_PY)
            .map_err(|e| format!("failed to write browser worker script: {e}"))?;

        let mut cmd = Command::new("python");
        cmd.arg("-u")
            .arg(&script_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn python browser worker (ensure Python + playwright installed): {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "browser worker missing stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "browser worker missing stdout".to_string())?;
        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            last_used_at: Instant::now(),
        })
    }

    fn call(&mut self, req: &Value) -> Result<Value, String> {
        let payload = serde_json::to_string(req).map_err(|e| e.to_string())?;
        writeln!(self.stdin, "{payload}").map_err(|e| format!("browser worker write failed: {e}"))?;
        self.stdin
            .flush()
            .map_err(|e| format!("browser worker flush failed: {e}"))?;
        let mut line = String::new();
        let n = self
            .stdout
            .read_line(&mut line)
            .map_err(|e| format!("browser worker read failed: {e}"))?;
        if n == 0 {
            return Err("browser worker exited unexpectedly".into());
        }
        serde_json::from_str::<Value>(line.trim())
            .map_err(|e| format!("invalid JSON from browser worker: {e}"))
    }

    fn shutdown(&mut self) {
        let _ = self.call(&json!({ "action": "close" }));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for BrowserWorkerProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static BROWSER_SINGLETON: OnceLock<Mutex<Option<BrowserWorkerProcess>>> = OnceLock::new();
static BROWSER_GC_INIT: Once = Once::new();

fn worker_slot() -> &'static Mutex<Option<BrowserWorkerProcess>> {
    BROWSER_GC_INIT.call_once(|| {
        let _ = std::thread::Builder::new()
            .name("reef-browser-idle-gc".to_string())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(60));
                let _ = reap_idle_browser_worker(Duration::from_secs(BROWSER_IDLE_TTL_SECS));
            });
    });
    BROWSER_SINGLETON.get_or_init(|| Mutex::new(None))
}

/// Closes the background Playwright Chromium worker if it has been idle longer than `ttl`.
pub fn reap_idle_browser_worker(ttl: Duration) -> bool {
    let Some(slot) = BROWSER_SINGLETON.get() else {
        return false;
    };
    let Ok(mut guard) = slot.lock() else {
        return false;
    };
    if let Some(worker) = guard.as_ref() {
        if worker.last_used_at.elapsed() >= ttl {
            if let Some(mut old) = guard.take() {
                old.shutdown();
                return true;
            }
        }
    }
    false
}

#[derive(Debug, Clone)]
pub struct BrowserExecResult {
    pub ok: bool,
    pub text: String,
    pub screenshot_path: Option<PathBuf>,
}

/// Executes a Background Browser Agent action without touching the user's real cursor/keyboard.
pub fn execute_browser_action(
    workspace_root: &Path,
    action: &str,
    args: &Value,
) -> BrowserExecResult {
    execute_browser_action_with_progress(workspace_root, action, args, |_, _, _, _| {})
}

/// H-03: Executes a Background Browser Agent action while reporting live sub-step progress
/// `(step_num, total_steps, step_action, target_preview)` during `browser_batch` pipelines.
pub fn execute_browser_action_with_progress<F>(
    workspace_root: &Path,
    action: &str,
    args: &Value,
    mut on_step: F,
) -> BrowserExecResult
where
    F: FnMut(usize, usize, &str, &str),
{
    let act = action.trim().to_ascii_lowercase();
    let mut guard = match worker_slot().lock() {
        Ok(g) => g,
        Err(e) => {
            return BrowserExecResult {
                ok: false,
                text: format!("[BROWSER ERROR]: mutex poisoned: {e}"),
                screenshot_path: None,
            }
        }
    };

    if act == "batch" {
        let steps = args
            .get("steps")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if steps.is_empty() {
            return BrowserExecResult {
                ok: false,
                text: "[BROWSER_BATCH ERROR]: missing non-empty 'steps' array".into(),
                screenshot_path: None,
            };
        }
        let stop_on_error = args
            .get("stop_on_error")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        drop(guard);

        let total_steps = steps.len().min(24);
        let mut lines = Vec::with_capacity(total_steps + 2);
        let mut last_shot: Option<PathBuf> = None;
        let mut all_ok = true;
        let mut executed = 0usize;
        for (idx, step) in steps.iter().take(24).enumerate() {
            let step_act = step
                .get("action")
                .or_else(|| step.get("op"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if step_act.is_empty() || step_act == "batch" {
                all_ok = false;
                lines.push(format!("[Step {} ERROR] invalid action '{}'", idx + 1, step_act));
                if stop_on_error {
                    break;
                }
                continue;
            }
            let target_hint: String = step
                .get("selector")
                .or_else(|| step.get("ref"))
                .or_else(|| step.get("url"))
                .or_else(|| step.get("key"))
                .or_else(|| step.get("path"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .chars()
                .take(48)
                .collect();
            on_step(idx + 1, total_steps, &step_act, &target_hint);
            let t0 = Instant::now();
            let step_res = execute_browser_action(workspace_root, &step_act, step);
            let elapsed_ms = t0.elapsed().as_millis();
            executed += 1;
            if let Some(sp) = step_res.screenshot_path {
                last_shot = Some(sp);
            }
            let status_tag = if step_res.ok { "OK" } else { "ERR" };
            let compact: String = step_res
                .text
                .trim()
                .chars()
                .take(if step_act == "snapshot" || step_act == "eval" || step_act == "console" {
                    1800
                } else {
                    420
                })
                .collect();
            lines.push(format!(
                "[Step {} {} {} ({}ms)]\n{}",
                idx + 1,
                step_act,
                status_tag,
                elapsed_ms,
                compact
            ));
            if !step_res.ok {
                all_ok = false;
                if stop_on_error {
                    break;
                }
            }
        }
        return BrowserExecResult {
            ok: all_ok,
            text: format!(
                "Browser Batch ({executed}/{} steps, ok={all_ok}):\n{}",
                steps.len().min(24),
                lines.join("\n")
            ),
            screenshot_path: last_shot,
        };
    }

    if act == "close" {
        if let Some(mut w) = guard.take() {
            w.shutdown();
        }
        return BrowserExecResult {
            ok: true,
            text: "Background browser closed cleanly.".into(),
            screenshot_path: None,
        };
    }

    if guard.is_none() {
        match BrowserWorkerProcess::spawn(workspace_root) {
            Ok(w) => *guard = Some(w),
            Err(e) => {
                return BrowserExecResult {
                    ok: false,
                    text: format!("[BROWSER ERROR]: {e}"),
                    screenshot_path: None,
                }
            }
        }
    }

    let mut req = args.clone();
    if !req.is_object() {
        req = json!({});
    }
    let mut screenshot_out: Option<PathBuf> = None;
    if let Some(obj) = req.as_object_mut() {
        obj.insert("action".into(), json!(act));
        if act == "screenshot" {
            let custom_rel = obj
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|raw| crate::crud::normalize_rel_path(raw, false).ok())
                .filter(|rel| !crate::crud::is_sensitive_or_reserved_path(rel));
            let rel = if let Some(r) = custom_rel {
                PathBuf::from(r)
            } else {
                let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S_%3f");
                PathBuf::from("agent-workspace")
                    .join("screenshots")
                    .join(format!("browser_{ts}.png"))
            };
            let full = workspace_root.join(&rel);
            obj.insert("out_path".into(), json!(full.to_string_lossy().to_string()));
            screenshot_out = Some(full);
        }
    }

    let resp = {
        let worker = guard.as_mut().unwrap();
        worker.last_used_at = Instant::now();
        match worker.call(&req) {
            Ok(v) => {
                worker.last_used_at = Instant::now();
                v
            }
            Err(e) => {
                // Reset crashed worker so next call respawns cleanly
                if let Some(mut dead) = guard.take() {
                    dead.shutdown();
                }
                return BrowserExecResult {
                    ok: false,
                    text: format!("[BROWSER ERROR]: {e}"),
                    screenshot_path: None,
                };
            }
        }
    };

    let ok = resp.get("ok").and_then(Value::as_bool).unwrap_or(false);
    if !ok {
        let err = resp
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("unknown browser error");
        return BrowserExecResult {
            ok: false,
            text: format!("[BROWSER ERROR]: {err}"),
            screenshot_path: None,
        };
    }

    let formatted = format_browser_response(&act, &resp, screenshot_out.as_deref(), workspace_root);
    BrowserExecResult {
        ok: true,
        text: formatted,
        screenshot_path: if act == "screenshot" {
            screenshot_out.filter(|p| p.exists())
        } else {
            None
        },
    }
}

fn format_browser_response(
    action: &str,
    resp: &Value,
    screenshot_path: Option<&Path>,
    workspace_root: &Path,
) -> String {
    match action {
        "open" | "snapshot" => {
            let url = resp.get("url").and_then(Value::as_str).unwrap_or("");
            let title = resp.get("title").and_then(Value::as_str).unwrap_or("");
            let mut out = format!("Browser Page: \"{title}\" ({url})\n");
            if let Some(els) = resp.get("elements").and_then(Value::as_array) {
                out.push_str(&format!("Interactive elements ({}):\n", els.len()));
                for el in els {
                    let r = el.get("ref").and_then(Value::as_str).unwrap_or("");
                    let tag = el.get("tag").and_then(Value::as_str).unwrap_or("");
                    let lbl = el.get("label").and_then(Value::as_str).unwrap_or("");
                    let href = el.get("href").and_then(Value::as_str).unwrap_or("");
                    let val = el.get("val").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("  [{r}] <{tag}> \"{lbl}\""));
                    if !val.is_empty() {
                        out.push_str(&format!(" value=\"{val}\""));
                    }
                    if !href.is_empty() {
                        out.push_str(&format!(" href=\"{href}\""));
                    }
                    out.push('\n');
                }
            }
            let text = resp
                .get("text")
                .or_else(|| resp.get("text_preview"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !text.trim().is_empty() {
                out.push_str("\nVisible text:\n");
                out.push_str(text);
            }
            out
        }
        "screenshot" => {
            let rel = screenshot_path
                .and_then(|p| p.strip_prefix(workspace_root).ok())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| {
                    resp.get("path")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                });
            let title = resp.get("title").and_then(Value::as_str).unwrap_or("");
            let url = resp.get("url").and_then(Value::as_str).unwrap_or("");
            format!("Captured background browser screenshot of \"{title}\" ({url}) -> `{rel}`.")
        }
        _ => serde_json::to_string_pretty(resp).unwrap_or_else(|_| resp.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_browser_guard() -> std::sync::MutexGuard<'static, ()> {
        static TEST_BROWSER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        TEST_BROWSER_LOCK
            .get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn live_background_browser_open_snapshot_type_click_eval_screenshot_close() {
        let _guard = test_browser_guard();
        // Verify end-to-end headless browser interaction against an offline data: URL
        let tmp = tempfile::tempdir().unwrap();
        let html = "data:text/html,<html><head><title>ReefBrowserTest</title></head><body>\
            <input id='q' placeholder='Search' />\
            <button id='go' onclick=\"document.getElementById('out').innerText='HELLO:' + document.getElementById('q').value\">Go</button>\
            <div id='out'>idle</div></body></html>";

        let r_open = execute_browser_action(tmp.path(), "open", &json!({ "url": html }));
        if !r_open.ok && r_open.text.contains("playwright") {
            // Skip cleanly only on CI machines without playwright installed
            return;
        }
        assert!(r_open.ok, "browser_open failed: {}", r_open.text);
        assert!(r_open.text.contains("ReefBrowserTest"));
        assert!(r_open.text.contains("[e1]"));

        let r_type = execute_browser_action(
            tmp.path(),
            "type",
            &json!({ "ref": "e1", "text": "REEF_BG_42" }),
        );
        assert!(r_type.ok, "browser_type failed: {}", r_type.text);

        let r_click = execute_browser_action(tmp.path(), "click", &json!({ "ref": "e2" }));
        assert!(r_click.ok, "browser_click failed: {}", r_click.text);

        let r_eval = execute_browser_action(
            tmp.path(),
            "eval",
            &json!({ "script": "document.getElementById('out').innerText" }),
        );
        assert!(r_eval.ok && r_eval.text.contains("HELLO:REEF_BG_42"), "browser_eval got: {}", r_eval.text);

        let r_shot = execute_browser_action(tmp.path(), "screenshot", &json!({}));
        assert!(r_shot.ok, "browser_screenshot failed: {}", r_shot.text);
        assert!(r_shot.screenshot_path.as_ref().map(|p| p.exists()).unwrap_or(false));

        let r_close = execute_browser_action(tmp.path(), "close", &json!({}));
        assert!(r_close.ok);
    }

    #[test]
    fn live_background_browser_batch_pipeline_and_stop_on_error() {
        let _guard = test_browser_guard();
        let tmp = tempfile::tempdir().unwrap();
        let html = "data:text/html,<html><head><title>ReefBatchQA</title></head><body>\
            <input id='name' placeholder='Name' />\
            <button id='apply' onclick=\"document.getElementById('res').innerText='APPLIED:' + document.getElementById('name').value\">Apply</button>\
            <div id='res'>pending</div></body></html>";

        // 1. Complete 6-step pipeline executed in ONE single `browser_batch` call with live progress callbacks!
        let mut progress_events: Vec<String> = Vec::new();
        let batch = execute_browser_action_with_progress(
            tmp.path(),
            "batch",
            &json!({
                "stop_on_error": true,
                "steps": [
                    { "action": "open", "url": html },
                    { "action": "type", "selector": "#name", "text": "BATCH_99" },
                    { "action": "click", "selector": "#apply" },
                    { "action": "eval", "script": "document.getElementById('res').innerText" },
                    { "action": "screenshot", "path": "qa_batch.png" },
                    { "action": "close" }
                ]
            }),
            |step, total, act, target| {
                progress_events.push(format!("{step}/{total}:{act}:{target}"));
            },
        );
        if !batch.ok && batch.text.contains("playwright") {
            return;
        }
        assert!(batch.ok, "browser_batch failed: {}", batch.text);
        assert_eq!(progress_events.len(), 6, "Expected 6 live progress events: {:?}", progress_events);
        assert!(progress_events[1].starts_with("2/6:type:#name"));
        assert!(progress_events[2].starts_with("3/6:click:#apply"));
        assert!(batch.text.contains("APPLIED:BATCH_99"), "Missing eval output: {}", batch.text);
        assert!(tmp.path().join("qa_batch.png").is_file(), "Custom screenshot path missing");
        assert!(batch.screenshot_path.as_ref().map(|p| p.exists()).unwrap_or(false));

        // 2. stop_on_error halts cleanly at the exact failing step without running subsequent steps
        let fail_batch = execute_browser_action(
            tmp.path(),
            "batch",
            &json!({
                "stop_on_error": true,
                "steps": [
                    { "action": "open", "url": html },
                    { "action": "eval", "script": "" },
                    { "action": "eval", "script": "'SHOULD_NOT_RUN'" }
                ]
            }),
        );
        assert!(!fail_batch.ok, "Expected batch failure on empty eval script");
        assert!(fail_batch.text.contains("Step 2 eval ERR"));
        assert!(!fail_batch.text.contains("SHOULD_NOT_RUN"));
        let _ = execute_browser_action(tmp.path(), "close", &json!({}));
    }
}
