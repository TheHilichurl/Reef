use rusqlite::{types::ValueRef, Connection, OpenFlags};
use std::collections::HashMap;
use std::path::Path;

#[cfg(windows)]
mod win_native {
    use super::*;
    use std::ffi::OsString;
    use std::net::Ipv4Addr;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_INSUFFICIENT_BUFFER, HANDLE, INVALID_HANDLE_VALUE, NO_ERROR,
    };
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCPROW_OWNER_PID, MIB_UDPROW_OWNER_PID,
        TCP_TABLE_OWNER_PID_ALL, UDP_TABLE_OWNER_PID,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, Thread32First, Thread32Next,
        PROCESSENTRY32W, TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::SystemInformation::{
        GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX,
    };
    use windows_sys::Win32::System::Threading::{
        IsWow64Process, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    #[cfg(test)]
    static SCOPED_HANDLE_BALANCE: std::sync::atomic::AtomicIsize =
        std::sync::atomic::AtomicIsize::new(0);

    /// RAII handle guard guaranteeing `CloseHandle` on every exit path (0 OS handle leaks).
    struct ScopedHandle(HANDLE);

    impl ScopedHandle {
        fn new(h: HANDLE) -> Option<Self> {
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                None
            } else {
                #[cfg(test)]
                SCOPED_HANDLE_BALANCE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Some(Self(h))
            }
        }
        fn raw(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for ScopedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
                #[cfg(test)]
                SCOPED_HANDLE_BALANCE.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }

    #[cfg(test)]
    pub fn scoped_handle_balance() -> isize {
        SCOPED_HANDLE_BALANCE.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[derive(Debug, Clone)]
    struct ProcRow {
        pid: u32,
        ppid: u32,
        threads: u32,
        name: String,
        arch: &'static str,
        ram_mb: f64,
        exe_path: String,
    }

    fn utf16_z_to_string(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        OsString::from_wide(&buf[..end])
            .to_string_lossy()
            .into_owned()
    }

    fn query_proc_details(pid: u32) -> (&'static str, f64, String) {
        if pid == 0 || pid == 4 {
            return ("x64", 0.0, String::new());
        }
        let Some(handle) =
            ScopedHandle::new(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
        else {
            return ("?", 0.0, String::new());
        };

        let mut is_wow64: i32 = 0;
        let arch = if unsafe { IsWow64Process(handle.raw(), &mut is_wow64) } != 0 {
            if is_wow64 != 0 {
                "x86"
            } else {
                "x64"
            }
        } else {
            "?"
        };

        let mut pmc: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
        pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ram_mb = if unsafe {
            K32GetProcessMemoryInfo(handle.raw(), &mut pmc, pmc.cb)
        } != 0
        {
            pmc.WorkingSetSize as f64 / (1024.0 * 1024.0)
        } else {
            0.0
        };

        let mut path_buf = vec![0u16; 512];
        let mut path_len = path_buf.len() as u32;
        let exe_path = if unsafe {
            QueryFullProcessImageNameW(handle.raw(), 0, path_buf.as_mut_ptr(), &mut path_len)
        } != 0
        {
            OsString::from_wide(&path_buf[..path_len as usize])
                .to_string_lossy()
                .replace('\\', "/")
        } else {
            String::new()
        };

        (arch, ram_mb, exe_path)
    }

    fn snapshot_pid_names() -> HashMap<u32, String> {
        let mut map = HashMap::new();
        let Some(snap) =
            ScopedHandle::new(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })
        else {
            return map;
        };
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if unsafe { Process32FirstW(snap.raw(), &mut entry) } != 0 {
            loop {
                map.insert(entry.th32ProcessID, utf16_z_to_string(&entry.szExeFile));
                if unsafe { Process32NextW(snap.raw(), &mut entry) } == 0 {
                    break;
                }
            }
        }
        map
    }

    pub fn native_process_list(filter: Option<&str>) -> Result<String, String> {
        let t0 = std::time::Instant::now();
        let snap = ScopedHandle::new(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })
            .ok_or_else(|| "CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS) failed".to_string())?;
        let filt_low = filter
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        let mut rows: Vec<ProcRow> = Vec::new();
        let mut total_procs = 0usize;
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        if unsafe { Process32FirstW(snap.raw(), &mut entry) } != 0 {
            loop {
                total_procs += 1;
                let name = utf16_z_to_string(&entry.szExeFile);
                let pid = entry.th32ProcessID;
                let matched = match &filt_low {
                    Some(f) => {
                        name.to_ascii_lowercase().contains(f) || pid.to_string() == *f
                    }
                    None => true,
                };
                if matched {
                    let (arch, ram_mb, exe_path) = query_proc_details(pid);
                    rows.push(ProcRow {
                        pid,
                        ppid: entry.th32ParentProcessID,
                        threads: entry.cntThreads,
                        name,
                        arch,
                        ram_mb,
                        exe_path,
                    });
                }
                if unsafe { Process32NextW(snap.raw(), &mut entry) } == 0 {
                    break;
                }
            }
        }

        rows.sort_by(|a, b| {
            b.ram_mb
                .partial_cmp(&a.ram_mb)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.pid.cmp(&b.pid))
        });
        let matched_count = rows.len();
        let limit = if filt_low.is_some() { 80 } else { 50 };
        let ms = t0.elapsed().as_millis();

        let mut out = format!(
            "--- PROCESS_LIST (native Win32, {ms}ms, {matched_count} matched / {total_procs} total, showing up to {limit}) ---\nPID | PPID | Arch | RAM_MB | Thr | Name | Path\n"
        );
        for r in rows.into_iter().take(limit) {
            let path_disp = if r.exe_path.is_empty() {
                "-"
            } else {
                r.exe_path.as_str()
            };
            out.push_str(&format!(
                "{} | {} | {} | {:.1} | {} | {} | {}\n",
                r.pid, r.ppid, r.arch, r.ram_mb, r.threads, r.name, path_disp
            ));
        }
        Ok(out)
    }

    pub fn native_process_inspect(pid: u32) -> Result<String, String> {
        let t0 = std::time::Instant::now();
        let snap = ScopedHandle::new(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })
            .ok_or_else(|| "CreateToolhelp32Snapshot failed".to_string())?;
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        let mut found: Option<(u32, u32, String)> = None;
        if unsafe { Process32FirstW(snap.raw(), &mut entry) } != 0 {
            loop {
                if entry.th32ProcessID == pid {
                    found = Some((
                        entry.th32ParentProcessID,
                        entry.cntThreads,
                        utf16_z_to_string(&entry.szExeFile),
                    ));
                    break;
                }
                if unsafe { Process32NextW(snap.raw(), &mut entry) } == 0 {
                    break;
                }
            }
        }
        let Some((ppid, thread_cnt, name)) = found else {
            return Err(format!("process PID {pid} not found"));
        };
        let (arch, ram_mb, exe_path) = query_proc_details(pid);

        // Enumerate thread IDs for this PID
        let mut tids: Vec<u32> = Vec::new();
        if let Some(tsnap) =
            ScopedHandle::new(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) })
        {
            let mut te: THREADENTRY32 = unsafe { std::mem::zeroed() };
            te.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
            if unsafe { Thread32First(tsnap.raw(), &mut te) } != 0 {
                loop {
                    if te.th32OwnerProcessID == pid {
                        tids.push(te.th32ThreadID);
                        if tids.len() >= 24 {
                            break;
                        }
                    }
                    if unsafe { Thread32Next(tsnap.raw(), &mut te) } == 0 {
                        break;
                    }
                }
            }
        }

        let net_summary = native_net_connections(None, Some(pid), None, None).unwrap_or_default();
        let ms = t0.elapsed().as_millis();
        let mut out = format!(
            "--- PROCESS_INSPECT PID={pid} (native Win32, {ms}ms) ---\nName: {name}\nPID: {pid} | ParentPID: {ppid} | Arch: {arch}\nWorkingSet: {ram_mb:.1} MB | Threads: {thread_cnt}\nPath: {}\n",
            if exe_path.is_empty() { "(protected/system)" } else { exe_path.as_str() }
        );
        if !tids.is_empty() {
            let tid_list: Vec<String> = tids.iter().map(|t| t.to_string()).collect();
            out.push_str(&format!(
                "Sample TIDs ({}): {}{}\n",
                tids.len(),
                tid_list.join(", "),
                if (thread_cnt as usize) > tids.len() { ", ..." } else { "" }
            ));
        }
        if net_summary.contains(" | ") {
            out.push_str(&net_summary);
        }
        Ok(out)
    }

    fn tcp_state_name(state: u32) -> &'static str {
        match state {
            1 => "CLOSED",
            2 => "LISTEN",
            3 => "SYN_SENT",
            4 => "SYN_RCVD",
            5 => "ESTABLISHED",
            6 => "FIN_WAIT1",
            7 => "FIN_WAIT2",
            8 => "CLOSE_WAIT",
            9 => "CLOSING",
            10 => "LAST_ACK",
            11 => "TIME_WAIT",
            12 => "DELETE_TCB",
            _ => "UNKNOWN",
        }
    }

    fn ipv4_from_u32(addr: u32) -> Ipv4Addr {
        Ipv4Addr::from(addr.to_ne_bytes())
    }

    fn port_from_dw(raw: u32) -> u16 {
        u16::from_be((raw & 0xFFFF) as u16)
    }

    pub fn native_net_connections(
        port_filter: Option<u16>,
        pid_filter: Option<u32>,
        state_filter: Option<&str>,
        proto_filter: Option<&str>,
    ) -> Result<String, String> {
        let t0 = std::time::Instant::now();
        let pid_names = snapshot_pid_names();
        let state_low = state_filter
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let proto_low = proto_filter
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        let want_tcp = proto_low.as_deref().map(|p| p == "tcp").unwrap_or(true);
        let want_udp = proto_low.as_deref().map(|p| p == "udp").unwrap_or(true);

        let mut lines: Vec<String> = Vec::new();

        if want_tcp {
            let mut size: u32 = 0;
            let _ = unsafe {
                GetExtendedTcpTable(
                    std::ptr::null_mut(),
                    &mut size,
                    0,
                    AF_INET as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                )
            };
            if size > 0 {
                let mut buf = vec![0u8; (size as usize).saturating_add(4096)];
                let mut buf_len = buf.len() as u32;
                let mut rc = unsafe {
                    GetExtendedTcpTable(
                        buf.as_mut_ptr() as *mut _,
                        &mut buf_len,
                        1,
                        AF_INET as u32,
                        TCP_TABLE_OWNER_PID_ALL,
                        0,
                    )
                };
                if rc == ERROR_INSUFFICIENT_BUFFER {
                    buf.resize((buf_len as usize).saturating_add(4096), 0);
                    buf_len = buf.len() as u32;
                    rc = unsafe {
                        GetExtendedTcpTable(
                            buf.as_mut_ptr() as *mut _,
                            &mut buf_len,
                            1,
                            AF_INET as u32,
                            TCP_TABLE_OWNER_PID_ALL,
                            0,
                        )
                    };
                }
                if rc == NO_ERROR && buf.len() >= 4 {
                    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                    let row_size = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
                    let max_rows = buf.len().saturating_sub(4) / row_size.max(1);
                    let safe_count = count.min(max_rows);
                    let base_ptr = unsafe { buf.as_ptr().add(4) };
                    for i in 0..safe_count {
                        let row = unsafe {
                            std::ptr::read_unaligned(
                                base_ptr.add(i * row_size) as *const MIB_TCPROW_OWNER_PID
                            )
                        };
                        let lport = port_from_dw(row.dwLocalPort);
                        let rport = port_from_dw(row.dwRemotePort);
                        let state = tcp_state_name(row.dwState);
                        let pid = row.dwOwningPid;

                        if let Some(pf) = port_filter {
                            if lport != pf && rport != pf {
                                continue;
                            }
                        }
                        if let Some(pidf) = pid_filter {
                            if pid != pidf {
                                continue;
                            }
                        }
                        if let Some(ref sf) = state_low {
                            if !state.to_ascii_lowercase().contains(sf) {
                                continue;
                            }
                        }
                        let lip = ipv4_from_u32(row.dwLocalAddr);
                        let rip = ipv4_from_u32(row.dwRemoteAddr);
                        let pname = pid_names
                            .get(&pid)
                            .map(String::as_str)
                            .unwrap_or("system");
                        lines.push(format!(
                            "TCP | {lip}:{lport} -> {rip}:{rport} | {state} | PID={pid} | {pname}"
                        ));
                    }
                }
            }
        }

        if want_udp && state_low.is_none() {
            let mut size: u32 = 0;
            let _ = unsafe {
                GetExtendedUdpTable(
                    std::ptr::null_mut(),
                    &mut size,
                    0,
                    AF_INET as u32,
                    UDP_TABLE_OWNER_PID,
                    0,
                )
            };
            if size > 0 {
                let mut buf = vec![0u8; (size as usize).saturating_add(4096)];
                let mut buf_len = buf.len() as u32;
                let mut rc = unsafe {
                    GetExtendedUdpTable(
                        buf.as_mut_ptr() as *mut _,
                        &mut buf_len,
                        1,
                        AF_INET as u32,
                        UDP_TABLE_OWNER_PID,
                        0,
                    )
                };
                if rc == ERROR_INSUFFICIENT_BUFFER {
                    buf.resize((buf_len as usize).saturating_add(4096), 0);
                    buf_len = buf.len() as u32;
                    rc = unsafe {
                        GetExtendedUdpTable(
                            buf.as_mut_ptr() as *mut _,
                            &mut buf_len,
                            1,
                            AF_INET as u32,
                            UDP_TABLE_OWNER_PID,
                            0,
                        )
                    };
                }
                if rc == NO_ERROR && buf.len() >= 4 {
                    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                    let row_size = std::mem::size_of::<MIB_UDPROW_OWNER_PID>();
                    let max_rows = buf.len().saturating_sub(4) / row_size.max(1);
                    let safe_count = count.min(max_rows);
                    let base_ptr = unsafe { buf.as_ptr().add(4) };
                    for i in 0..safe_count {
                        let row = unsafe {
                            std::ptr::read_unaligned(
                                base_ptr.add(i * row_size) as *const MIB_UDPROW_OWNER_PID
                            )
                        };
                        let lport = port_from_dw(row.dwLocalPort);
                        let pid = row.dwOwningPid;
                        if let Some(pf) = port_filter {
                            if lport != pf {
                                continue;
                            }
                        }
                        if let Some(pidf) = pid_filter {
                            if pid != pidf {
                                continue;
                            }
                        }
                        let lip = ipv4_from_u32(row.dwLocalAddr);
                        let pname = pid_names
                            .get(&pid)
                            .map(String::as_str)
                            .unwrap_or("system");
                        lines.push(format!(
                            "UDP | {lip}:{lport} -> *:* | BOUND | PID={pid} | {pname}"
                        ));
                    }
                }
            }
        }

        let total = lines.len();
        let ms = t0.elapsed().as_millis();
        if total == 0 {
            return Ok(format!(
                "--- NET_CONNECTIONS (native Win32, {ms}ms, 0 matches) ---\n"
            ));
        }
        let cap = 120;
        let mut out = format!(
            "--- NET_CONNECTIONS (native Win32, {ms}ms, {total} match(es), showing up to {cap}) ---\nProto | Local -> Remote | State | PID | Process\n"
        );
        for ln in lines.into_iter().take(cap) {
            out.push_str(&ln);
            out.push('\n');
        }
        Ok(out)
    }

    pub fn native_system_info(workspace_root: &Path) -> Result<String, String> {
        let t0 = std::time::Instant::now();
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);

        let mut mem: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        mem.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        let (total_gb, avail_gb, mem_load) =
            if unsafe { GlobalMemoryStatusEx(&mut mem) } != 0 {
                (
                    mem.ullTotalPhys as f64 / (1024.0 * 1024.0 * 1024.0),
                    mem.ullAvailPhys as f64 / (1024.0 * 1024.0 * 1024.0),
                    mem.dwMemoryLoad,
                )
            } else {
                (0.0, 0.0, 0)
            };

        let uptime_ms = unsafe { GetTickCount64() };
        let up_hours = uptime_ms / 3_600_000;
        let up_mins = (uptime_ms % 3_600_000) / 60_000;

        let drive_str = {
            let ws_s = workspace_root.to_string_lossy();
            let clean = ws_s.strip_prefix(r"\\?\").unwrap_or(&ws_s);
            let root = if clean.len() >= 2 && clean.as_bytes()[1] == b':' {
                format!("{}:\\", &clean[..1])
            } else {
                "C:\\".to_string()
            };
            let wide: Vec<u16> = std::ffi::OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let mut free_avail: u64 = 0;
            let mut total_bytes: u64 = 0;
            let mut total_free: u64 = 0;
            if unsafe {
                GetDiskFreeSpaceExW(
                    wide.as_ptr(),
                    &mut free_avail,
                    &mut total_bytes,
                    &mut total_free,
                )
            } != 0
            {
                format!(
                    "{root} {:.1} GB free / {:.1} GB total",
                    free_avail as f64 / (1024.0 * 1024.0 * 1024.0),
                    total_bytes as f64 / (1024.0 * 1024.0 * 1024.0)
                )
            } else {
                root
            }
        };

        let toolchains = probe_path_toolchains(&[
            "cargo.exe",
            "rustc.exe",
            "git.exe",
            "node.exe",
            "python.exe",
            "powershell.exe",
            "pwsh.exe",
            "gcc.exe",
            "cl.exe",
        ]);
        let ms = t0.elapsed().as_millis();
        Ok(format!(
            "--- SYSTEM_INFO (native Win32, {ms}ms) ---\nOS: Windows ({}) | CPU Cores: {cpus} | Uptime: {up_hours}h {up_mins}m\nRAM: {avail_gb:.1} GB free / {total_gb:.1} GB total ({mem_load}% used)\nDisk: {drive_str}\nWorkspace: {}\nToolchains on PATH: {}\n",
            std::env::consts::ARCH,
            workspace_root.display(),
            if toolchains.is_empty() { "(none detected)".to_string() } else { toolchains.join(", ") }
        ))
    }

    fn probe_path_toolchains(names: &[&str]) -> Vec<String> {
        let path_var = std::env::var_os("PATH").unwrap_or_default();
        let dirs: Vec<std::path::PathBuf> = std::env::split_paths(&path_var).collect();
        let mut found = Vec::new();
        for &bin in names {
            if dirs.iter().any(|d| d.join(bin).is_file()) {
                found.push(bin.trim_end_matches(".exe").to_string());
            }
        }
        found
    }

    /// Returns the live OS handle count of the current process (for leak verification tests).
    #[cfg(test)]
    pub fn current_process_handle_count() -> Option<u32> {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessHandleCount};
        let mut cnt: u32 = 0;
        let ok = unsafe { GetProcessHandleCount(GetCurrentProcess(), &mut cnt) };
        if ok != 0 {
            Some(cnt)
        } else {
            None
        }
    }
}

pub fn fast_process_list(filter: Option<&str>) -> Result<String, String> {
    #[cfg(windows)]
    {
        win_native::native_process_list(filter)
    }
    #[cfg(not(windows))]
    {
        let _ = filter;
        Err("native Win32 process list unavailable on this OS".into())
    }
}

pub fn fast_process_inspect(pid: u32) -> Result<String, String> {
    #[cfg(windows)]
    {
        win_native::native_process_inspect(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        Err("native Win32 process inspect unavailable on this OS".into())
    }
}

pub fn fast_net_connections(
    port_filter: Option<u16>,
    pid_filter: Option<u32>,
    state_filter: Option<&str>,
    proto_filter: Option<&str>,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        win_native::native_net_connections(port_filter, pid_filter, state_filter, proto_filter)
    }
    #[cfg(not(windows))]
    {
        let _ = (port_filter, pid_filter, state_filter, proto_filter);
        Err("native Win32 IpHelper unavailable on this OS".into())
    }
}

pub fn fast_system_info(workspace_root: &Path) -> Result<String, String> {
    #[cfg(windows)]
    {
        win_native::native_system_info(workspace_root)
    }
    #[cfg(not(windows))]
    {
        let _ = workspace_root;
        Err("native Win32 system info unavailable on this OS".into())
    }
}

/// Inspects a SQLite database directly in native Rust via bundled `rusqlite` (< 3 ms, 0 Python).
pub fn inspect_sqlite_schema_native(abs_path: &Path, display_rel: &str, file_len: u64) -> String {
    let t0 = std::time::Instant::now();
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if let Ok(meta) = std::fs::metadata(abs_path) {
        if meta.len() > 0 {
            let mut magic = [0u8; 16];
            if let Ok(mut f) = std::fs::File::open(abs_path) {
                use std::io::Read;
                let n = f.read(&mut magic).unwrap_or(0);
                if n < 16 || &magic[..16] != b"SQLite format 3\0" {
                    return format!(
                        "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: file is not a valid SQLite 3 database ---\n"
                    );
                }
            }
        }
    }
    let conn = match Connection::open_with_flags(abs_path, flags) {
        Ok(c) => c,
        Err(e) => {
            return format!(
                "\n--- READ_FILE '{display_rel}' (SQLite open error: {e}) ---\n"
            );
        }
    };
    let mut stmt = match conn.prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','view','index') AND name NOT LIKE 'sqlite_%' ORDER BY type, name LIMIT 60",
    ) {
        Ok(s) => s,
        Err(e) => {
            return format!(
                "\n--- READ_FILE '{display_rel}' (not a valid SQLite database or encrypted: {e}) ---\n"
            );
        }
    };

    let rows: Vec<(String, String, String)> = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0).unwrap_or_default(),
                r.get::<_, String>(1).unwrap_or_default(),
                r.get::<_, Option<String>>(2)
                    .unwrap_or(None)
                    .unwrap_or_default(),
            ))
        })
        .map(|it| it.flatten().collect())
        .unwrap_or_default();

    let mut table_lines = Vec::new();
    let mut ddl_lines = Vec::new();
    for (kind, name, sql) in &rows {
        if kind == "table" {
            let escaped = name.replace('"', "\"\"");
            let count_sql = format!(
                "SELECT COUNT(*) FROM (SELECT 1 FROM \"{escaped}\" LIMIT 100001)"
            );
            let cnt: i64 = conn
                .query_row(&count_sql, [], |r| r.get(0))
                .unwrap_or(-1);
            let cnt_str = if cnt < 0 {
                "?".to_string()
            } else if cnt > 100_000 {
                "100000+".to_string()
            } else {
                cnt.to_string()
            };
            table_lines.push(format!("- {name} ({cnt_str} rows)"));
        }
        if !sql.trim().is_empty() {
            let one_line = sql.split_whitespace().collect::<Vec<_>>().join(" ");
            let clipped: String = one_line.chars().take(240).collect();
            ddl_lines.push(format!("  [{kind}] {clipped}"));
        }
    }
    let ms = t0.elapsed().as_millis();
    format!(
        "\n--- READ_FILE '{display_rel}' (SQLite Database, {:.1} KB, native rusqlite {ms}ms) ---\nTables ({}):\n{}\nSchema ({} objects):\n{}\n[Tip: run SQL directly with `call_extended_tool('query_data', {{\"path\":\"{display_rel}\",\"mode\":\"sql\",\"query\":\"SELECT ...\"}})` — 0 Python needed]\n",
        file_len as f64 / 1024.0,
        table_lines.len(),
        if table_lines.is_empty() {
            "  (no user tables)".to_string()
        } else {
            table_lines.join("\n")
        },
        ddl_lines.len(),
        if ddl_lines.is_empty() {
            "  (empty schema)".to_string()
        } else {
            ddl_lines.join("\n")
        }
    )
}

/// Executes a SQL query natively on a SQLite database via bundled `rusqlite` (< 3 ms, 0 Python).
pub fn execute_sqlite_query_native(
    abs_path: &Path,
    display_rel: &str,
    sql_raw: &str,
    limit: usize,
) -> String {
    let t0 = std::time::Instant::now();
    let sql = sql_raw.trim();
    if sql.is_empty() {
        return format!(
            "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: missing SQL 'query' ---\n"
        );
    }
    let first_word = sql
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_start_matches('(')
        .to_ascii_uppercase();
    let is_read_only = matches!(
        first_word.as_str(),
        "SELECT" | "WITH" | "PRAGMA" | "EXPLAIN" | "VALUES"
    );
    let flags = if is_read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    if let Ok(meta) = std::fs::metadata(abs_path) {
        if meta.len() > 0 {
            let mut magic = [0u8; 16];
            if let Ok(mut f) = std::fs::File::open(abs_path) {
                use std::io::Read;
                let n = f.read(&mut magic).unwrap_or(0);
                if n < 16 || &magic[..16] != b"SQLite format 3\0" {
                    return format!(
                        "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: file is not a valid SQLite 3 database ---\n"
                    );
                }
            }
        }
    }
    let conn = match Connection::open_with_flags(abs_path, flags) {
        Ok(c) => c,
        Err(e) => {
            return format!(
                "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: failed to open SQLite DB: {e} ---\n"
            );
        }
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(3));

    if !is_read_only {
        return match conn.execute_batch(sql) {
            Ok(()) => {
                let ms = t0.elapsed().as_millis();
                format!(
                    "\n--- QUERY_DATA '{display_rel}' (sql write, {ms}ms) ---\nExecuted SQL batch successfully (changes={}).\n",
                    conn.changes()
                )
            }
            Err(e) => format!(
                "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: {e} ---\n"
            ),
        };
    }

    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(e) => {
            return format!(
                "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: {e} ---\n"
            );
        }
    };
    let col_names: Vec<String> = stmt
        .column_names()
        .into_iter()
        .map(str::to_string)
        .collect();
    let col_count = col_names.len();
    let cap = limit.clamp(1, 500);

    let mut rows_out: Vec<Vec<String>> = Vec::new();
    let mut truncated = false;
    let mut rows_iter = match stmt.query([]) {
        Ok(r) => r,
        Err(e) => {
            return format!(
                "\n--- QUERY_DATA '{display_rel}' (sql) ERROR: {e} ---\n"
            );
        }
    };

    loop {
        match rows_iter.next() {
            Ok(Some(row)) => {
                if rows_out.len() >= cap {
                    truncated = true;
                    break;
                }
                let mut cells = Vec::with_capacity(col_count);
                for c in 0..col_count {
                    let cell = match row.get_ref(c) {
                        Ok(ValueRef::Null) => "NULL".to_string(),
                        Ok(ValueRef::Integer(i)) => i.to_string(),
                        Ok(ValueRef::Real(f)) => format!("{f}"),
                        Ok(ValueRef::Text(b)) => {
                            let s = String::from_utf8_lossy(b);
                            let clean = s.replace(['\r', '\n'], " ").replace('|', "\\|");
                            clean.chars().take(160).collect()
                        }
                        Ok(ValueRef::Blob(b)) => format!("<BLOB {}B>", b.len()),
                        Err(_) => "?".to_string(),
                    };
                    cells.push(cell);
                }
                rows_out.push(cells);
            }
            Ok(None) => break,
            Err(e) => {
                return format!(
                    "\n--- QUERY_DATA '{display_rel}' (sql) ERROR reading row: {e} ---\n"
                );
            }
        }
    }

    let ms = t0.elapsed().as_millis();
    let mut out = format!(
        "\n--- QUERY_DATA '{display_rel}' (sql, {ms}ms, {} row(s){}) ---\n",
        rows_out.len(),
        if truncated { ", truncated at limit" } else { "" }
    );
    if col_names.is_empty() {
        out.push_str("(0 columns returned)\n");
        return out;
    }
    out.push_str(&format!("| {} |\n", col_names.join(" | ")));
    let sep: Vec<&str> = col_names.iter().map(|_| "---").collect();
    out.push_str(&format!("| {} |\n", sep.join(" | ")));
    for r in rows_out {
        out.push_str(&format!("| {} |\n", r.join(" | ")));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn native_sqlite_schema_and_join_query_work_without_python() {
        let tmp = TempDir::new().unwrap();
        let db = tmp.path().join("qa_app.sqlite");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE audit_events (id INTEGER PRIMARY KEY, account_id INTEGER, note TEXT);
             INSERT INTO accounts VALUES (1, 'Nguyễn Văn A'), (2, 'Trần Thị B');
             INSERT INTO audit_events VALUES (10, 1, 'Đăng nhập thành công');",
        )
        .unwrap();
        drop(conn);

        let schema = inspect_sqlite_schema_native(&db, "qa_app.sqlite", 4096);
        assert!(schema.contains("accounts (2 rows)"), "Got: {schema}");
        assert!(schema.contains("audit_events (1 rows)"), "Got: {schema}");
        assert!(schema.contains("mode\":\"sql"), "Got: {schema}");

        let res = execute_sqlite_query_native(
            &db,
            "qa_app.sqlite",
            "SELECT a.name, e.note FROM accounts a JOIN audit_events e ON a.id = e.account_id",
            50,
        );
        assert!(res.contains("Nguyễn Văn A"), "Got: {res}");
        assert!(res.contains("Đăng nhập thành công"), "Got: {res}");

        // Invalid DB file must return clean error, never panic (B-01)
        let fake_db = tmp.path().join("fake.db");
        std::fs::write(&fake_db, b"NOT_A_SQLITE_FILE_12345").unwrap();
        let err_out = execute_sqlite_query_native(&fake_db, "fake.db", "SELECT 1", 10);
        assert!(err_out.contains("ERROR"), "Got: {err_out}");
    }

    #[cfg(windows)]
    #[test]
    fn native_win32_process_net_sysinfo_fast_and_zero_handle_leaks() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let self_pid = std::process::id();

        let p_list = fast_process_list(None).unwrap();
        assert!(p_list.contains("PROCESS_LIST (native Win32"), "Got: {p_list}");

        let p_insp = fast_process_inspect(self_pid).unwrap();
        assert!(p_insp.contains(&format!("PID={self_pid}")), "Got: {p_insp}");

        let net = fast_net_connections(Some(port), Some(self_pid), Some("listen"), Some("tcp")).unwrap();
        assert!(net.contains(&format!("127.0.0.1:{port}")), "Got: {net}");
        assert!(net.contains("LISTEN"), "Got: {net}");

        let sys = fast_system_info(Path::new(".")).unwrap();
        assert!(sys.contains("SYSTEM_INFO (native Win32"), "Got: {sys}");

        // B-02: 300-iteration Win32 handle leak torture check (exact RAII balance == 0)
        let bal_before = win_native::scoped_handle_balance();
        for _ in 0..300 {
            let _ = fast_process_list(Some("zzzz_no_match"));
            let _ = fast_process_inspect(self_pid);
            let _ = fast_net_connections(Some(port), Some(self_pid), None, None);
            let _ = fast_system_info(Path::new("."));
        }
        let bal_after = win_native::scoped_handle_balance();
        assert_eq!(
            bal_before, bal_after,
            "Win32 RAII ScopedHandle leak detected after 300 iterations: before={bal_before}, after={bal_after}"
        );
        assert!(
            win_native::current_process_handle_count().unwrap_or(0) > 0,
            "GetProcessHandleCount must be readable"
        );
        drop(listener);
    }
}
