//! A ProjFS provider for the mount probe (spikes/fs-mount-probe): it projects a backing folder (the
//! stand-in for another computer's disk) into a virtualization root, and logs every callback, so the
//! probe can say what ProjFS asks the provider for and what it then keeps on the local disk.
//!
//!   projfs-probe serve <root> <backing> <stopfile> [hang-name hang-ms]
//!   projfs-probe state <path>     PrjGetOnDiskFileState of one file
//!   projfs-probe alloc <path>     the file's allocated bytes on disk (GetCompressedFileSizeW)
//!   projfs-probe update <root> <backing> <relpath>   ask ProjFS to refresh one projected file
//!
//! Windows only. No crates: the ProjFS calls are declared here from ProjectedFSLib.lib.
#![allow(non_snake_case, non_camel_case_types, clippy::missing_safety_doc)]

#[cfg(not(windows))]
fn main() {
    eprintln!("projfs-probe runs on Windows only");
    std::process::exit(2);
}

#[cfg(windows)]
fn main() {
    win::main();
}

#[cfg(windows)]
mod win {
    use std::collections::HashMap;
    use std::ffi::{c_void, OsStr, OsString};
    use std::fs;
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    type HRESULT = i32;
    type PCWSTR = *const u16;
    type CTX = *mut c_void;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct GUID {
        d1: u32,
        d2: u16,
        d3: u16,
        d4: [u8; 8],
    }
    impl GUID {
        fn key(&self) -> u128 {
            let mut b = [0u8; 16];
            b[0..4].copy_from_slice(&self.d1.to_le_bytes());
            b[4..6].copy_from_slice(&self.d2.to_le_bytes());
            b[6..8].copy_from_slice(&self.d3.to_le_bytes());
            b[8..16].copy_from_slice(&self.d4);
            u128::from_le_bytes(b)
        }
    }

    #[repr(C)]
    pub struct PRJ_CALLBACK_DATA {
        Size: u32,
        Flags: i32,
        NamespaceVirtualizationContext: CTX,
        CommandId: i32,
        FileId: GUID,
        DataStreamId: GUID,
        FilePathName: PCWSTR,
        VersionInfo: *mut c_void,
        TriggeringProcessId: u32,
        TriggeringProcessImageFileName: PCWSTR,
        InstanceContext: *mut c_void,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct PRJ_FILE_BASIC_INFO {
        IsDirectory: u8,
        FileSize: i64,
        CreationTime: i64,
        LastAccessTime: i64,
        LastWriteTime: i64,
        ChangeTime: i64,
        FileAttributes: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct PRJ_PLACEHOLDER_INFO {
        FileBasicInfo: PRJ_FILE_BASIC_INFO,
        Ea: [u32; 2],
        Security: [u32; 2],
        Streams: [u32; 2],
        ProviderID: [u8; 128],
        ContentID: [u8; 128],
        VariableData: [u8; 1],
    }

    type StartEnum = unsafe extern "system" fn(*const PRJ_CALLBACK_DATA, *const GUID) -> HRESULT;
    type GetEnum = unsafe extern "system" fn(*const PRJ_CALLBACK_DATA, *const GUID, PCWSTR, *mut c_void) -> HRESULT;
    type Placeholder = unsafe extern "system" fn(*const PRJ_CALLBACK_DATA) -> HRESULT;
    type FileData = unsafe extern "system" fn(*const PRJ_CALLBACK_DATA, u64, u32) -> HRESULT;

    #[repr(C)]
    pub struct PRJ_CALLBACKS {
        StartDirectoryEnumerationCallback: Option<StartEnum>,
        EndDirectoryEnumerationCallback: Option<StartEnum>,
        GetDirectoryEnumerationCallback: Option<GetEnum>,
        GetPlaceholderInfoCallback: Option<Placeholder>,
        GetFileDataCallback: Option<FileData>,
        QueryFileNameCallback: Option<Placeholder>,
        NotificationCallback: *const c_void,
        CancelCommandCallback: Option<unsafe extern "system" fn(*const PRJ_CALLBACK_DATA)>,
    }

    #[link(name = "ProjectedFSLib")]
    extern "system" {
        fn PrjMarkDirectoryAsPlaceholder(root: PCWSTR, target: PCWSTR, version: *const c_void, id: *const GUID) -> HRESULT;
        fn PrjStartVirtualizing(root: PCWSTR, cb: *const PRJ_CALLBACKS, inst: *const c_void, opts: *const c_void, ctx: *mut CTX) -> HRESULT;
        fn PrjStopVirtualizing(ctx: CTX);
        fn PrjFillDirEntryBuffer(name: PCWSTR, info: *const PRJ_FILE_BASIC_INFO, handle: *mut c_void) -> HRESULT;
        fn PrjWritePlaceholderInfo(ctx: CTX, name: PCWSTR, info: *const PRJ_PLACEHOLDER_INFO, size: u32) -> HRESULT;
        fn PrjAllocateAlignedBuffer(ctx: CTX, size: usize) -> *mut c_void;
        fn PrjFreeAlignedBuffer(buf: *const c_void);
        fn PrjWriteFileData(ctx: CTX, stream: *const GUID, buf: *const c_void, off: u64, len: u32) -> HRESULT;
        fn PrjFileNameMatch(name: PCWSTR, pattern: PCWSTR) -> u8;
        fn PrjFileNameCompare(a: PCWSTR, b: PCWSTR) -> i32;
        fn PrjGetOnDiskFileState(name: PCWSTR, state: *mut i32) -> HRESULT;
        fn PrjUpdateFileIfNeeded(ctx: CTX, name: PCWSTR, info: *const PRJ_PLACEHOLDER_INFO, size: u32, flags: i32, why: *mut i32) -> HRESULT;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCompressedFileSizeW(name: PCWSTR, high: *mut u32) -> u32;
    }

    const S_OK: HRESULT = 0;
    const NOT_FOUND: HRESULT = 0x8007_0002u32 as i32;
    const INSUFFICIENT: HRESULT = 0x8007_007Au32 as i32;
    const E_FAIL: HRESULT = 0x8000_4005u32 as i32;
    const RESTART_SCAN: i32 = 1;

    struct State {
        backing: PathBuf,
        hang: Option<(String, u64)>,
        enums: Mutex<HashMap<u128, (Vec<(Vec<u16>, PRJ_FILE_BASIC_INFO)>, usize)>>,
    }
    static STATE: OnceLock<State> = OnceLock::new();

    fn wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(Some(0)).collect()
    }
    unsafe fn from_wide(p: PCWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while *p.add(n) != 0 {
            n += 1;
        }
        OsString::from_wide(std::slice::from_raw_parts(p, n)).to_string_lossy().into_owned()
    }
    fn log(line: String) {
        let mut o = std::io::stdout();
        let _ = writeln!(o, "{}", line);
        let _ = o.flush();
    }
    fn basic(m: &fs::Metadata) -> PRJ_FILE_BASIC_INFO {
        PRJ_FILE_BASIC_INFO {
            IsDirectory: m.is_dir() as u8,
            FileSize: if m.is_dir() { 0 } else { m.len() as i64 },
            CreationTime: m.creation_time() as i64,
            LastAccessTime: m.last_access_time() as i64,
            LastWriteTime: m.last_write_time() as i64,
            ChangeTime: m.last_write_time() as i64,
            FileAttributes: m.file_attributes(),
        }
    }
    fn backing(rel: &str) -> PathBuf {
        let s = STATE.get().unwrap();
        if rel.is_empty() { s.backing.clone() } else { s.backing.join(rel) }
    }
    fn placeholder_info(m: &fs::Metadata) -> PRJ_PLACEHOLDER_INFO {
        let mut info: PRJ_PLACEHOLDER_INFO = unsafe { std::mem::zeroed() };
        info.FileBasicInfo = basic(m);
        // The content id is the far file's mtime and size: what PrjUpdateFileIfNeeded compares.
        let tag = format!("{}:{}", m.last_write_time(), m.len());
        info.ContentID[..tag.len()].copy_from_slice(tag.as_bytes());
        info
    }

    unsafe extern "system" fn start_enum(d: *const PRJ_CALLBACK_DATA, id: *const GUID) -> HRESULT {
        let rel = from_wide((*d).FilePathName);
        let mut entries: Vec<(Vec<u16>, PRJ_FILE_BASIC_INFO)> = Vec::new();
        match fs::read_dir(backing(&rel)) {
            Ok(rd) => {
                for e in rd.flatten() {
                    if let Ok(m) = e.metadata() {
                        entries.push((wide(&e.file_name()), basic(&m)));
                    }
                }
            }
            Err(_) => return NOT_FOUND,
        }
        entries.sort_by(|a, b| PrjFileNameCompare(a.0.as_ptr(), b.0.as_ptr()).cmp(&0));
        log(format!("[cb] enum-start path={:?} entries={} pid={}", rel, entries.len(), (*d).TriggeringProcessId));
        STATE.get().unwrap().enums.lock().unwrap().insert((*id).key(), (entries, 0));
        S_OK
    }
    unsafe extern "system" fn end_enum(_d: *const PRJ_CALLBACK_DATA, id: *const GUID) -> HRESULT {
        STATE.get().unwrap().enums.lock().unwrap().remove(&(*id).key());
        S_OK
    }
    unsafe extern "system" fn get_enum(d: *const PRJ_CALLBACK_DATA, id: *const GUID, expr: PCWSTR, handle: *mut c_void) -> HRESULT {
        let mut all = STATE.get().unwrap().enums.lock().unwrap();
        let Some((entries, idx)) = all.get_mut(&(*id).key()) else { return E_FAIL };
        if (*d).Flags & RESTART_SCAN != 0 {
            *idx = 0;
        }
        while *idx < entries.len() {
            let (name, info) = &entries[*idx];
            if !expr.is_null() && *expr != 0 && PrjFileNameMatch(name.as_ptr(), expr) == 0 {
                *idx += 1;
                continue;
            }
            let hr = PrjFillDirEntryBuffer(name.as_ptr(), info, handle);
            if hr == INSUFFICIENT {
                break;
            }
            if hr != S_OK {
                return hr;
            }
            *idx += 1;
        }
        S_OK
    }
    unsafe extern "system" fn get_placeholder(d: *const PRJ_CALLBACK_DATA) -> HRESULT {
        let rel = from_wide((*d).FilePathName);
        let Ok(m) = fs::metadata(backing(&rel)) else { return NOT_FOUND };
        log(format!("[cb] placeholder path={:?} size={} pid={}", rel, m.len(), (*d).TriggeringProcessId));
        let info = placeholder_info(&m);
        PrjWritePlaceholderInfo((*d).NamespaceVirtualizationContext, (*d).FilePathName, &info, std::mem::size_of::<PRJ_PLACEHOLDER_INFO>() as u32)
    }
    unsafe extern "system" fn get_file_data(d: *const PRJ_CALLBACK_DATA, off: u64, len: u32) -> HRESULT {
        let rel = from_wide((*d).FilePathName);
        let image = from_wide((*d).TriggeringProcessImageFileName);
        log(format!("[cb] filedata path={:?} offset={} length={} by={}", rel, off, len, image.rsplit('\\').next().unwrap_or("")));
        if let Some((name, ms)) = &STATE.get().unwrap().hang {
            if rel.contains(name.as_str()) {
                log(format!("[cb] hanging {} ms on {:?}", ms, rel));
                std::thread::sleep(Duration::from_millis(*ms));
            }
        }
        let ctx = (*d).NamespaceVirtualizationContext;
        let Ok(mut f) = fs::File::open(backing(&rel)) else { return NOT_FOUND };
        if f.seek(SeekFrom::Start(off)).is_err() {
            return E_FAIL;
        }
        const CHUNK: usize = 1 << 20;
        let buf = PrjAllocateAlignedBuffer(ctx, CHUNK) as *mut u8;
        if buf.is_null() {
            return E_FAIL;
        }
        let mut done: u64 = 0;
        let mut hr = S_OK;
        while done < len as u64 {
            let want = std::cmp::min(CHUNK as u64, len as u64 - done) as usize;
            let slice = std::slice::from_raw_parts_mut(buf, want);
            let mut got = 0;
            while got < want {
                match f.read(&mut slice[got..]) {
                    Ok(0) => break,
                    Ok(n) => got += n,
                    Err(_) => break,
                }
            }
            if got == 0 {
                hr = E_FAIL;
                break;
            }
            hr = PrjWriteFileData(ctx, &(*d).DataStreamId, buf as *const c_void, off + done, got as u32);
            if hr != S_OK {
                break;
            }
            done += got as u64;
        }
        PrjFreeAlignedBuffer(buf as *const c_void);
        hr
    }

    fn guid() -> GUID {
        let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let p = std::process::id() as u128;
        let x = t ^ (p << 64) ^ 0x5a5a_1234_9876_abcd_0f0f_f0f0_1357_2468;
        let b = x.to_le_bytes();
        GUID { d1: u32::from_le_bytes([b[0], b[1], b[2], b[3]]), d2: u16::from_le_bytes([b[4], b[5]]), d3: (u16::from_le_bytes([b[6], b[7]]) & 0x0fff) | 0x4000, d4: [b[8] | 0x80, b[9], b[10], b[11], b[12], b[13], b[14], b[15]] }
    }

    fn start(root: &Path, back: &Path, hang: Option<(String, u64)>) -> CTX {
        let _ = STATE.set(State { backing: back.to_path_buf(), hang, enums: Mutex::new(HashMap::new()) });
        fs::create_dir_all(root).expect("create root");
        let wroot = wide(root.as_os_str());
        // A root keeps its instance id: a provider that starts again must present the same one.
        let idfile = root.with_extension("projfs-id");
        let id = match fs::read(&idfile) {
            Ok(b) if b.len() == 16 => GUID { d1: u32::from_le_bytes([b[0], b[1], b[2], b[3]]), d2: u16::from_le_bytes([b[4], b[5]]), d3: u16::from_le_bytes([b[6], b[7]]), d4: [b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]] },
            _ => {
                let g = guid();
                let mut b = Vec::with_capacity(16);
                b.extend_from_slice(&g.d1.to_le_bytes());
                b.extend_from_slice(&g.d2.to_le_bytes());
                b.extend_from_slice(&g.d3.to_le_bytes());
                b.extend_from_slice(&g.d4);
                let _ = fs::write(&idfile, &b);
                g
            }
        };
        let hr = unsafe { PrjMarkDirectoryAsPlaceholder(wroot.as_ptr(), std::ptr::null(), std::ptr::null(), &id) };
        log(format!("[projfs] mark-root hr=0x{:08x}", hr as u32));
        let cb = PRJ_CALLBACKS {
            StartDirectoryEnumerationCallback: Some(start_enum),
            EndDirectoryEnumerationCallback: Some(end_enum),
            GetDirectoryEnumerationCallback: Some(get_enum),
            GetPlaceholderInfoCallback: Some(get_placeholder),
            GetFileDataCallback: Some(get_file_data),
            QueryFileNameCallback: None,
            NotificationCallback: std::ptr::null(),
            CancelCommandCallback: None,
        };
        let cb = Box::leak(Box::new(cb));
        let mut ctx: CTX = std::ptr::null_mut();
        let hr = unsafe { PrjStartVirtualizing(wroot.as_ptr(), cb, std::ptr::null(), std::ptr::null(), &mut ctx) };
        log(format!("[projfs] start hr=0x{:08x}", hr as u32));
        if hr != S_OK {
            std::process::exit(3);
        }
        ctx
    }

    pub fn main() {
        let a: Vec<String> = std::env::args().collect();
        match a.get(1).map(|s| s.as_str()) {
            Some("serve") => {
                let (root, back, stop) = (PathBuf::from(&a[2]), PathBuf::from(&a[3]), PathBuf::from(&a[4]));
                let hang = a.get(5).map(|n| (n.clone(), a.get(6).and_then(|m| m.parse().ok()).unwrap_or(60_000)));
                let ctx = start(&root, &back, hang);
                log(format!("{{\"ready\":true,\"pid\":{}}}", std::process::id()));
                while !stop.exists() {
                    std::thread::sleep(Duration::from_millis(200));
                }
                unsafe { PrjStopVirtualizing(ctx) };
                log("[projfs] stopped".into());
            }
            Some("state") => {
                let w = wide(OsStr::new(&a[2]));
                let mut st = 0i32;
                let hr = unsafe { PrjGetOnDiskFileState(w.as_ptr(), &mut st) };
                let names = [(1, "placeholder"), (2, "hydrated"), (4, "dirty"), (8, "full"), (16, "tombstone")];
                let named: Vec<&str> = names.iter().filter(|(b, _)| st & b != 0).map(|(_, n)| *n).collect();
                println!("hr=0x{:08x} state={} {}", hr as u32, st, named.join("|"));
            }
            Some("alloc") => {
                let w = wide(OsStr::new(&a[2]));
                let mut hi = 0u32;
                let lo = unsafe { GetCompressedFileSizeW(w.as_ptr(), &mut hi) };
                println!("{}", ((hi as u64) << 32) | lo as u64);
            }
            Some("update") => {
                // A second virtualization instance can't attach to a live root; this mode is only for after the
                // provider stopped: it restarts, refreshes one file from the far disk, and stops.
                let (root, back, rel) = (PathBuf::from(&a[2]), PathBuf::from(&a[3]), a[4].clone());
                let ctx = start(&root, &back, None);
                let m = fs::metadata(back.join(&rel)).expect("far file");
                let info = placeholder_info(&m);
                let w = wide(OsStr::new(&rel));
                let mut why = 0i32;
                let hr = unsafe { PrjUpdateFileIfNeeded(ctx, w.as_ptr(), &info, std::mem::size_of::<PRJ_PLACEHOLDER_INFO>() as u32, 0, &mut why) };
                println!("update hr=0x{:08x} failureReason={}", hr as u32, why);
                unsafe { PrjStopVirtualizing(ctx) };
            }
            _ => {
                eprintln!("usage: projfs-probe serve|state|alloc|update …");
                std::process::exit(2);
            }
        }
    }
}
