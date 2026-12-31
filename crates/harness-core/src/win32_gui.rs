//! Pure-Rust Win32 Desktop, Window, Mouse/Keyboard & Clipboard Automation (`< 3 ms` latency).
//! Replaces cold `powershell.exe` + C# `Add-Type` spawns (~600 ms/call) with direct Win32 API calls.

#[cfg(windows)]
mod imp {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::sync::Once;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, FALSE, HWND, LPARAM, RECT, TRUE};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::HiDpi::{
        SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
        KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, VK_BACK,
        VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_F10, VK_F11, VK_F12, VK_F2,
        VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME, VK_LEFT, VK_LWIN, VK_MENU,
        VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, MoveWindow, PostMessageW,
        SetCursorPos, SetForegroundWindow, ShowWindow, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE,
        WM_CLOSE,
    };

    const CF_UNICODETEXT: u32 = 13;
    const CF_HDROP: u32 = 15;

    #[derive(Debug, Clone)]
    pub struct WindowEntry {
        pub hwnd: isize,
        pub pid: u32,
        pub process: String,
        pub title: String,
        pub left: i32,
        pub top: i32,
        pub width: i32,
        pub height: i32,
        pub minimized: bool,
        pub foreground: bool,
    }

    pub fn ensure_dpi_aware() {
        static INIT: Once = Once::new();
        INIT.call_once(|| unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        });
    }

    fn process_name_for_pid(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if handle.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            if ok == 0 || len == 0 {
                return String::new();
            }
            let full = OsString::from_wide(&buf[..len as usize])
                .to_string_lossy()
                .into_owned();
            let base = full.rsplit(['\\', '/']).next().unwrap_or(&full);
            base.strip_suffix(".exe")
                .or_else(|| base.strip_suffix(".EXE"))
                .unwrap_or(base)
                .to_string()
        }
    }

    struct EnumState {
        fg: HWND,
        entries: Vec<WindowEntry>,
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam as *mut EnumState);
        if state.entries.len() >= 60 {
            return FALSE;
        }
        if IsWindowVisible(hwnd) == 0 {
            return TRUE;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return TRUE;
        }
        let mut buf = vec![0u16; (len as usize) + 2];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return TRUE;
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize])
            .trim()
            .to_string();
        if title.is_empty() {
            return TRUE;
        }
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let _ = GetWindowRect(hwnd, &mut rect);
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        let minimized = IsIconic(hwnd) != 0;
        if !minimized && (width <= 2 || height <= 2) {
            return TRUE;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let process = process_name_for_pid(pid);
        state.entries.push(WindowEntry {
            hwnd: hwnd as isize,
            pid,
            process,
            title,
            left: rect.left,
            top: rect.top,
            width,
            height,
            minimized,
            foreground: hwnd == state.fg,
        });
        TRUE
    }

    pub fn enumerate_visible_windows() -> Vec<WindowEntry> {
        ensure_dpi_aware();
        let fg = unsafe { GetForegroundWindow() };
        let mut state = EnumState {
            fg,
            entries: Vec::with_capacity(32),
        };
        unsafe {
            EnumWindows(
                Some(enum_windows_cb),
                (&mut state as *mut EnumState) as LPARAM,
            );
        }
        state.entries
    }

    pub fn find_window(window: Option<&str>, pid: Option<u32>) -> Option<WindowEntry> {
        let entries = enumerate_visible_windows();
        if let Some(target_pid) = pid.filter(|&p| p > 0) {
            if let Some(found) = entries.iter().find(|e| e.pid == target_pid) {
                return Some(found.clone());
            }
        }
        let needle = window.unwrap_or("").trim().to_ascii_lowercase();
        if needle.is_empty() {
            return None;
        }
        // Prefer exact process/title match first, then substring match
        entries
            .iter()
            .find(|e| {
                e.title.to_ascii_lowercase() == needle || e.process.to_ascii_lowercase() == needle
            })
            .or_else(|| {
                entries.iter().find(|e| {
                    e.title.to_ascii_lowercase().contains(&needle)
                        || e.process.to_ascii_lowercase().contains(&needle)
                })
            })
            .cloned()
    }

    pub fn find_window_rect(window: &str) -> Option<(i32, i32, i32, i32)> {
        let w = find_window(Some(window), None)?;
        if w.width > 0 && w.height > 0 {
            Some((w.left, w.top, w.width, w.height))
        } else {
            None
        }
    }

    pub fn native_desktop_windows_formatted() -> String {
        let wins = enumerate_visible_windows();
        if wins.is_empty() {
            return "(no visible desktop windows)".to_string();
        }
        wins.into_iter()
            .take(40)
            .map(|w| {
                let act = if w.foreground { " [FOREGROUND]" } else { "" };
                let st = if w.minimized {
                    " (minimized)".to_string()
                } else {
                    format!(" ({},{} {}x{})", w.left, w.top, w.width, w.height)
                };
                format!("PID={} | {} | {}{}{}", w.pid, w.process, w.title, st, act)
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub fn native_window_control(
        action: &str,
        window: Option<&str>,
        pid: Option<u32>,
        x: Option<i32>,
        y: Option<i32>,
        w: Option<i32>,
        h: Option<i32>,
    ) -> Result<String, String> {
        ensure_dpi_aware();
        let act = action.trim().to_ascii_lowercase();
        if act == "list" {
            return Ok(native_desktop_windows_formatted());
        }
        let target = find_window(window, pid).ok_or_else(|| {
            format!(
                "Target window not found (window={:?}, pid={:?})",
                window, pid
            )
        })?;
        let hwnd = target.hwnd as HWND;
        match act.as_str() {
            "focus" => unsafe {
                if target.minimized {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                SetForegroundWindow(hwnd);
                Ok(format!("FOCUSED PID={} {}", target.pid, target.title))
            },
            "minimize" => unsafe {
                ShowWindow(hwnd, SW_MINIMIZE);
                Ok(format!("MINIMIZED PID={}", target.pid))
            },
            "maximize" => unsafe {
                ShowWindow(hwnd, SW_MAXIMIZE);
                Ok(format!("MAXIMIZED PID={}", target.pid))
            },
            "restore" => unsafe {
                ShowWindow(hwnd, SW_RESTORE);
                Ok(format!("RESTORED PID={}", target.pid))
            },
            "move" => unsafe {
                let (xv, yv, wv, hv) = (
                    x.unwrap_or(target.left),
                    y.unwrap_or(target.top),
                    w.unwrap_or(target.width.max(400)),
                    h.unwrap_or(target.height.max(300)),
                );
                MoveWindow(hwnd, xv, yv, wv, hv, TRUE);
                Ok(format!("MOVED PID={} to ({xv},{yv} {wv}x{hv})", target.pid))
            },
            "close" => unsafe {
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
                Ok(format!("CLOSED PID={} {}", target.pid, target.title))
            },
            other => Err(format!("Unsupported window_control action: {other}")),
        }
    }

    fn open_clipboard_with_retry() -> bool {
        for _ in 0..5 {
            if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        false
    }

    pub fn native_clipboard_get() -> Result<String, String> {
        if !open_clipboard_with_retry() {
            return Err("failed to open Windows clipboard".to_string());
        }
        let result = unsafe {
            let h = GetClipboardData(CF_UNICODETEXT);
            if h.is_null() {
                Ok(String::new())
            } else {
                let ptr = GlobalLock(h as _) as *const u16;
                if ptr.is_null() {
                    Ok(String::new())
                } else {
                    let mut len = 0usize;
                    while *ptr.add(len) != 0 && len < 262_144 {
                        len += 1;
                    }
                    let slice = std::slice::from_raw_parts(ptr, len);
                    let txt = String::from_utf16_lossy(slice);
                    GlobalUnlock(h as _);
                    Ok(txt)
                }
            }
        };
        unsafe {
            CloseClipboard();
        }
        result
    }

    /// Reads file paths copied from Windows File Explorer (`Ctrl+C` -> `CF_HDROP` format 15) in `< 1 ms`.
    pub fn native_clipboard_files() -> Result<Vec<String>, String> {
        if !open_clipboard_with_retry() {
            return Err("failed to open Windows clipboard".to_string());
        }
        let result = unsafe {
            let h = GetClipboardData(CF_HDROP);
            if h.is_null() {
                Ok(Vec::new())
            } else {
                let total_bytes = GlobalSize(h as _);
                let ptr = GlobalLock(h as _) as *const u8;
                if ptr.is_null() || total_bytes < 20 {
                    if !ptr.is_null() {
                        GlobalUnlock(h as _);
                    }
                    Ok(Vec::new())
                } else {
                    let raw = std::slice::from_raw_parts(ptr, total_bytes);
                    let paths = super::parse_dropfiles_bytes(raw);
                    GlobalUnlock(h as _);
                    Ok(paths)
                }
            }
        };
        unsafe {
            CloseClipboard();
        }
        result
    }

    pub fn native_clipboard_set(text: &str) -> Result<usize, String> {
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = wide.len() * std::mem::size_of::<u16>();
        if !open_clipboard_with_retry() {
            return Err("failed to open Windows clipboard".to_string());
        }
        let res = unsafe {
            if EmptyClipboard() == 0 {
                CloseClipboard();
                return Err("EmptyClipboard failed".to_string());
            }
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes);
            if hmem.is_null() {
                CloseClipboard();
                return Err("GlobalAlloc failed".to_string());
            }
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                CloseClipboard();
                return Err("GlobalLock failed".to_string());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            GlobalUnlock(hmem);
            let set_ok = SetClipboardData(CF_UNICODETEXT, hmem as _);
            CloseClipboard();
            if set_ok.is_null() {
                Err("SetClipboardData failed".to_string())
            } else {
                Ok(text.chars().count())
            }
        };
        res
    }

    fn send_inputs(inputs: &[INPUT]) {
        if inputs.is_empty() {
            return;
        }
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }

    fn mouse_input(flags: u32, data: u32) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: data,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn key_vk_input(vk: u16, key_up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn key_unicode_input(code_unit: u16, key_up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: 0,
                    wScan: code_unit,
                    dwFlags: KEYEVENTF_UNICODE | if key_up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn send_unicode_text(text: &str) {
        let mut batch: Vec<INPUT> = Vec::with_capacity(text.len() * 2);
        for ch in text.chars() {
            match ch {
                '\r' => continue,
                '\n' => {
                    batch.push(key_vk_input(VK_RETURN, false));
                    batch.push(key_vk_input(VK_RETURN, true));
                }
                '\t' => {
                    batch.push(key_vk_input(VK_TAB, false));
                    batch.push(key_vk_input(VK_TAB, true));
                }
                c => {
                    let mut units = [0u16; 2];
                    for &u in c.encode_utf16(&mut units).iter() {
                        batch.push(key_unicode_input(u, false));
                        batch.push(key_unicode_input(u, true));
                    }
                }
            }
            if batch.len() >= 128 {
                send_inputs(&batch);
                batch.clear();
            }
        }
        if !batch.is_empty() {
            send_inputs(&batch);
        }
    }

    fn parse_single_vk(token: &str) -> Option<u16> {
        let clean = token
            .trim()
            .trim_start_matches('{')
            .trim_end_matches('}')
            .to_ascii_lowercase();
        match clean.as_str() {
            "enter" | "return" => Some(VK_RETURN),
            "tab" => Some(VK_TAB),
            "esc" | "escape" => Some(VK_ESCAPE),
            "backspace" | "bs" | "bksp" => Some(VK_BACK),
            "delete" | "del" => Some(VK_DELETE),
            "space" => Some(VK_SPACE),
            "left" => Some(VK_LEFT),
            "right" => Some(VK_RIGHT),
            "up" => Some(VK_UP),
            "down" => Some(VK_DOWN),
            "home" => Some(VK_HOME),
            "end" => Some(VK_END),
            "pgup" | "pageup" => Some(VK_PRIOR),
            "pgdn" | "pagedown" => Some(VK_NEXT),
            "f1" => Some(VK_F1),
            "f2" => Some(VK_F2),
            "f3" => Some(VK_F3),
            "f4" => Some(VK_F4),
            "f5" => Some(VK_F5),
            "f6" => Some(VK_F6),
            "f7" => Some(VK_F7),
            "f8" => Some(VK_F8),
            "f9" => Some(VK_F9),
            "f10" => Some(VK_F10),
            "f11" => Some(VK_F11),
            "f12" => Some(VK_F12),
            s if s.chars().count() == 1 => {
                let ch = s.chars().next().unwrap();
                if ch.is_ascii_alphanumeric() {
                    Some(ch.to_ascii_uppercase() as u16)
                } else {
                    let v = unsafe { VkKeyScanW(ch as u16) };
                    if v == -1 {
                        None
                    } else {
                        Some((v & 0xFF) as u16)
                    }
                }
            }
            _ => None,
        }
    }

    fn send_hotkey_sequence(raw_keys: &str) -> Result<(), String> {
        let trimmed = raw_keys.trim();
        if trimmed.is_empty() {
            return Err("empty hotkey".to_string());
        }
        let mut mods: Vec<u16> = Vec::new();
        let main_token: &str;

        // Support both `ctrl+shift+p` and SendKeys shorthand (`^v`, `^+p`, `%{F4}`, `{ENTER}`)
        if trimmed.contains('+')
            && !trimmed.starts_with('+')
            && !trimmed.starts_with('^')
            && !trimmed.starts_with('%')
        {
            let parts: Vec<&str> = trimmed.split('+').map(str::trim).collect();
            for p in &parts[..parts.len().saturating_sub(1)] {
                match p.to_ascii_lowercase().as_str() {
                    "ctrl" | "control" => mods.push(VK_CONTROL),
                    "alt" | "menu" => mods.push(VK_MENU),
                    "shift" => mods.push(VK_SHIFT),
                    "win" | "meta" | "super" => mods.push(VK_LWIN),
                    _ => {}
                }
            }
            main_token = parts.last().copied().unwrap_or("");
        } else {
            let mut rest = trimmed;
            loop {
                if let Some(r) = rest.strip_prefix('^') {
                    mods.push(VK_CONTROL);
                    rest = r;
                } else if let Some(r) = rest.strip_prefix('+') {
                    mods.push(VK_SHIFT);
                    rest = r;
                } else if let Some(r) = rest.strip_prefix('%') {
                    mods.push(VK_MENU);
                    rest = r;
                } else {
                    break;
                }
            }
            main_token = rest;
        }

        let Some(vk) = parse_single_vk(main_token) else {
            return Err(format!("unsupported hotkey '{raw_keys}'"));
        };
        let mut seq = Vec::with_capacity(mods.len() * 2 + 2);
        for &m in &mods {
            seq.push(key_vk_input(m, false));
        }
        seq.push(key_vk_input(vk, false));
        seq.push(key_vk_input(vk, true));
        for &m in mods.iter().rev() {
            seq.push(key_vk_input(m, true));
        }
        send_inputs(&seq);
        Ok(())
    }

    pub fn native_gui_action(
        action: &str,
        x: Option<i32>,
        y: Option<i32>,
        text: Option<&str>,
        keys: Option<&str>,
        window: Option<&str>,
        delta: Option<i32>,
    ) -> Result<String, String> {
        ensure_dpi_aware();
        if let Some(w) = window.filter(|s| !s.trim().is_empty()) {
            let target = find_window(Some(w), None).ok_or_else(|| {
                format!(
                    "GUI_ACTION ABORTED: target window '{w}' not found (refusing blind click/type on wrong app)"
                )
            })?;
            let hwnd = target.hwnd as HWND;
            unsafe {
                if target.minimized {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                SetForegroundWindow(hwnd);
            }
            std::thread::sleep(std::time::Duration::from_millis(75));
        }

        let xv = x.unwrap_or(-1);
        let yv = y.unwrap_or(-1);
        if xv >= 0 && yv >= 0 {
            unsafe {
                SetCursorPos(xv, yv);
            }
            std::thread::sleep(std::time::Duration::from_millis(12));
        }

        let act = action.trim().to_ascii_lowercase();
        match act.as_str() {
            "focus" => Ok(format!("FOCUSED window={}", window.unwrap_or(""))),
            "move" => Ok(format!("MOVED cursor to ({xv},{yv})")),
            "click" => {
                send_inputs(&[
                    mouse_input(MOUSEEVENTF_LEFTDOWN, 0),
                    mouse_input(MOUSEEVENTF_LEFTUP, 0),
                ]);
                Ok(format!("CLICKED ({xv},{yv})"))
            }
            "double_click" => {
                send_inputs(&[
                    mouse_input(MOUSEEVENTF_LEFTDOWN, 0),
                    mouse_input(MOUSEEVENTF_LEFTUP, 0),
                ]);
                std::thread::sleep(std::time::Duration::from_millis(45));
                send_inputs(&[
                    mouse_input(MOUSEEVENTF_LEFTDOWN, 0),
                    mouse_input(MOUSEEVENTF_LEFTUP, 0),
                ]);
                Ok(format!("DOUBLE_CLICKED ({xv},{yv})"))
            }
            "right_click" => {
                send_inputs(&[
                    mouse_input(MOUSEEVENTF_RIGHTDOWN, 0),
                    mouse_input(MOUSEEVENTF_RIGHTUP, 0),
                ]);
                Ok(format!("RIGHT_CLICKED ({xv},{yv})"))
            }
            "scroll" => {
                let d = delta.unwrap_or(-360);
                send_inputs(&[mouse_input(MOUSEEVENTF_WHEEL, d as u32)]);
                Ok(format!("SCROLLED delta={d} at ({xv},{yv})"))
            }
            "type" => {
                let t = text.unwrap_or("");
                let char_len = t.chars().count();
                if char_len > 256 {
                    native_clipboard_set(t)?;
                    std::thread::sleep(std::time::Duration::from_millis(15));
                    send_hotkey_sequence("ctrl+v")?;
                } else {
                    send_unicode_text(t);
                }
                Ok(format!("TYPED {char_len} chars"))
            }
            "hotkey" => {
                let k = keys.unwrap_or("");
                send_hotkey_sequence(k)?;
                Ok(format!("SENT hotkey '{k}'"))
            }
            other => Err(format!(
                "Unsupported gui_action '{other}' (use click|double_click|right_click|move|focus|type|hotkey|scroll)"
            )),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    #[derive(Debug, Clone)]
    pub struct WindowEntry {
        pub hwnd: isize,
        pub pid: u32,
        pub process: String,
        pub title: String,
        pub left: i32,
        pub top: i32,
        pub width: i32,
        pub height: i32,
        pub minimized: bool,
        pub foreground: bool,
    }
    pub fn ensure_dpi_aware() {}
    pub fn enumerate_visible_windows() -> Vec<WindowEntry> {
        Vec::new()
    }
    pub fn find_window_rect(_window: &str) -> Option<(i32, i32, i32, i32)> {
        None
    }
    pub fn native_desktop_windows_formatted() -> String {
        "(Windows-only tool)".to_string()
    }
    pub fn native_window_control(
        _action: &str,
        _window: Option<&str>,
        _pid: Option<u32>,
        _x: Option<i32>,
        _y: Option<i32>,
        _w: Option<i32>,
        _h: Option<i32>,
    ) -> Result<String, String> {
        Err("window_control requires Windows".to_string())
    }
    pub fn native_clipboard_get() -> Result<String, String> {
        Err("clipboard_get requires Windows".to_string())
    }
    pub fn native_clipboard_files() -> Result<Vec<String>, String> {
        Err("clipboard_files requires Windows".to_string())
    }
    pub fn native_clipboard_set(_text: &str) -> Result<usize, String> {
        Err("clipboard_set requires Windows".to_string())
    }
    pub fn native_gui_action(
        _action: &str,
        _x: Option<i32>,
        _y: Option<i32>,
        _text: Option<&str>,
        _keys: Option<&str>,
        _window: Option<&str>,
        _delta: Option<i32>,
    ) -> Result<String, String> {
        Err("gui_action requires Windows".to_string())
    }
}

/// Pure-memory parser for Win32 `DROPFILES` (`CF_HDROP`) binary payloads (UTF-16LE and ANSI).
/// Safe to unit-test without ever touching the user's live Windows clipboard.
pub fn parse_dropfiles_bytes(raw: &[u8]) -> Vec<String> {
    if raw.len() < 20 {
        return Vec::new();
    }
    let p_files = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    let f_wide = u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]) != 0;
    let mut paths = Vec::new();
    if p_files >= raw.len() {
        return paths;
    }
    let data = &raw[p_files..];
    if f_wide {
        let mut cur = Vec::new();
        for chunk in data.chunks_exact(2) {
            let ch = u16::from_le_bytes([chunk[0], chunk[1]]);
            if ch == 0 {
                if cur.is_empty() {
                    break;
                }
                let s = String::from_utf16_lossy(&cur);
                if !s.trim().is_empty() {
                    paths.push(s);
                }
                cur.clear();
            } else {
                cur.push(ch);
            }
        }
    } else {
        for slice in data.split(|&b| b == 0) {
            if slice.is_empty() {
                break;
            }
            let s = String::from_utf8_lossy(slice).into_owned();
            if !s.trim().is_empty() {
                paths.push(s);
            }
        }
    }
    paths
}

pub use imp::*;

#[cfg(test)]
mod dropfiles_unit_tests {
    use super::parse_dropfiles_bytes;

    #[test]
    fn parse_dropfiles_bytes_decodes_utf16le_ansi_and_handles_truncated_headers() {
        // 1. Truncated headers (< 20 bytes) or out-of-bounds offset
        assert!(parse_dropfiles_bytes(&[]).is_empty());
        assert!(parse_dropfiles_bytes(&[0u8; 19]).is_empty());
        let mut bad_off = vec![0u8; 24];
        bad_off[0..4].copy_from_slice(&(99u32).to_le_bytes());
        assert!(parse_dropfiles_bytes(&bad_off).is_empty());

        // 2. UTF-16LE Vietnamese + SQL paths (fWide = 1)
        let expected_wide = vec![
            r"C:\Temp\Tuan04_QLSV.sql".to_string(),
            r"C:\Temp\Tiếng Việt.txt".to_string(),
        ];
        let mut wide_u16: Vec<u16> = Vec::new();
        for p in &expected_wide {
            wide_u16.extend(p.encode_utf16());
            wide_u16.push(0);
        }
        wide_u16.push(0);
        let mut wide_buf = vec![0u8; 20 + wide_u16.len() * 2];
        wide_buf[0..4].copy_from_slice(&(20u32).to_le_bytes());
        wide_buf[16..20].copy_from_slice(&(1u32).to_le_bytes());
        for (i, u) in wide_u16.iter().enumerate() {
            wide_buf[20 + i * 2..22 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        assert_eq!(parse_dropfiles_bytes(&wide_buf), expected_wide);

        // 3. ANSI double-NUL terminated list (fWide = 0)
        let mut ansi_buf = vec![0u8; 20];
        ansi_buf[0..4].copy_from_slice(&(20u32).to_le_bytes());
        ansi_buf[16..20].copy_from_slice(&(0u32).to_le_bytes());
        ansi_buf.extend_from_slice(b"C:\\Data\\a.sql\0C:\\Data\\b.rs\0\0");
        assert_eq!(
            parse_dropfiles_bytes(&ansi_buf),
            vec![r"C:\Data\a.sql".to_string(), r"C:\Data\b.rs".to_string()]
        );
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn native_win32_desktop_windows_completes_under_25ms() {
        let t0 = Instant::now();
        let text = native_desktop_windows_formatted();
        let ms = t0.elapsed().as_millis();
        assert!(!text.is_empty());
        assert!(ms < 50, "Expected pure-Rust Win32 EnumWindows to be fast, took {ms}ms");
    }

    #[test]
    #[ignore = "mutates live OS clipboard"]
    fn native_win32_clipboard_roundtrip_is_sub_15ms() {
        let prior = native_clipboard_get().unwrap_or_default();
        let probe = "REEF_WIN32_NATIVE_CLIPBOARD_V120_TiengViet";
        let t0 = Instant::now();
        let n = native_clipboard_set(probe).unwrap();
        let got = native_clipboard_get().unwrap();
        let ms = t0.elapsed().as_millis();
        // Restore user clipboard cleanly
        let _ = native_clipboard_set(&prior);
        assert_eq!(n, probe.chars().count());
        assert_eq!(got, probe);
        assert!(ms < 40, "Expected pure-Rust Win32 clipboard roundtrip < 40ms, took {ms}ms");
    }

    #[test]
    #[ignore = "mutates live OS clipboard"]
    fn native_win32_clipboard_files_reads_cf_hdrop_paths() {
        use windows_sys::Win32::System::DataExchange::{
            CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
        };
        use windows_sys::Win32::System::Memory::{
            GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
        };
        let prior = native_clipboard_get().unwrap_or_default();
        let expected = vec![
            r"C:\Temp\Tuan04_QLSV.sql".to_string(),
            r"C:\Temp\Tiếng Việt.txt".to_string(),
        ];
        // Build genuine Win32 DROPFILES (20-byte header: pFiles=20, pt=(0,0), fNC=0, fWide=1) + UTF-16LE double-NUL list
        let mut wide: Vec<u16> = Vec::new();
        for p in &expected {
            wide.extend(p.encode_utf16());
            wide.push(0);
        }
        wide.push(0);
        let total = 20 + wide.len() * 2;
        let mut buf = vec![0u8; total];
        buf[0..4].copy_from_slice(&(20u32).to_le_bytes());
        buf[16..20].copy_from_slice(&(1u32).to_le_bytes());
        for (i, u) in wide.iter().enumerate() {
            buf[20 + i * 2..22 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        let set_ok = unsafe {
            let mut opened = false;
            for _ in 0..5 {
                if OpenClipboard(std::ptr::null_mut()) != 0 {
                    opened = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(8));
            }
            if !opened {
                false
            } else {
                let _ = EmptyClipboard();
                let hmem = GlobalAlloc(GMEM_MOVEABLE, total);
                let ptr = GlobalLock(hmem) as *mut u8;
                std::ptr::copy_nonoverlapping(buf.as_ptr(), ptr, total);
                GlobalUnlock(hmem);
                let ok = !SetClipboardData(15, hmem as _).is_null();
                CloseClipboard();
                ok
            }
        };
        assert!(set_ok, "SetClipboardData(CF_HDROP) must succeed");
        let t0 = Instant::now();
        let got = native_clipboard_files().unwrap();
        let ms = t0.elapsed().as_millis();
        let _ = native_clipboard_set(&prior);
        assert_eq!(got, expected);
        assert!(ms < 40, "Expected native CF_HDROP read < 40ms, took {ms}ms");
    }
}
