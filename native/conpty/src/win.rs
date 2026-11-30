// The Windows half: the pseudo-console, the shell on it, the job that holds the shell's process tree, and the relay.
// Every Win32 call is declared here by hand (no crate), each with the layout Windows' headers give it.
#![allow(non_snake_case, dead_code, clippy::upper_case_acronyms)]

use crate::args::{self, Mode, Run};
use crate::frame::{self, Input};
use std::ffi::{c_void, OsStr};
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use std::sync::mpsc;
use std::time::Duration;

type HANDLE = *mut c_void;
type BOOL = i32;
type HRESULT = i32;

const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
const INFINITE: u32 = 0xFFFF_FFFF;
const WAIT_OBJECT_0: u32 = 0;
const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
const CREATE_SUSPENDED: u32 = 0x0000_0004;
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
const CP_UTF8: u32 = 65001;

#[repr(C)]
#[derive(Clone, Copy)]
struct COORD {
    X: i16,
    Y: i16,
}

#[repr(C)]
struct STARTUPINFOW {
    cb: u32,
    lpReserved: *mut u16,
    lpDesktop: *mut u16,
    lpTitle: *mut u16,
    dwX: u32,
    dwY: u32,
    dwXSize: u32,
    dwYSize: u32,
    dwXCountChars: u32,
    dwYCountChars: u32,
    dwFillAttribute: u32,
    dwFlags: u32,
    wShowWindow: u16,
    cbReserved2: u16,
    lpReserved2: *mut u8,
    hStdInput: HANDLE,
    hStdOutput: HANDLE,
    hStdError: HANDLE,
}

#[repr(C)]
struct STARTUPINFOEXW {
    StartupInfo: STARTUPINFOW,
    lpAttributeList: *mut c_void,
}

#[repr(C)]
struct PROCESS_INFORMATION {
    hProcess: HANDLE,
    hThread: HANDLE,
    dwProcessId: u32,
    dwThreadId: u32,
}

#[repr(C)]
struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    PerProcessUserTimeLimit: i64,
    PerJobUserTimeLimit: i64,
    LimitFlags: u32,
    MinimumWorkingSetSize: usize,
    MaximumWorkingSetSize: usize,
    ActiveProcessLimit: u32,
    Affinity: usize,
    PriorityClass: u32,
    SchedulingClass: u32,
}

#[repr(C)]
struct IO_COUNTERS {
    ReadOperationCount: u64,
    WriteOperationCount: u64,
    OtherOperationCount: u64,
    ReadTransferCount: u64,
    WriteTransferCount: u64,
    OtherTransferCount: u64,
}

#[repr(C)]
struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION,
    IoInfo: IO_COUNTERS,
    ProcessMemoryLimit: usize,
    JobMemoryLimit: usize,
    PeakProcessMemoryUsed: usize,
    PeakJobMemoryUsed: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreatePipe(hReadPipe: *mut HANDLE, hWritePipe: *mut HANDLE, lpPipeAttributes: *const c_void, nSize: u32) -> BOOL;
    fn CloseHandle(hObject: HANDLE) -> BOOL;
    fn ReadFile(hFile: HANDLE, lpBuffer: *mut u8, nNumberOfBytesToRead: u32, lpNumberOfBytesRead: *mut u32, lpOverlapped: *mut c_void) -> BOOL;
    fn WriteFile(hFile: HANDLE, lpBuffer: *const u8, nNumberOfBytesToWrite: u32, lpNumberOfBytesWritten: *mut u32, lpOverlapped: *mut c_void) -> BOOL;
    fn InitializeProcThreadAttributeList(lpAttributeList: *mut c_void, dwAttributeCount: u32, dwFlags: u32, lpSize: *mut usize) -> BOOL;
    fn UpdateProcThreadAttribute(lpAttributeList: *mut c_void, dwFlags: u32, Attribute: usize, lpValue: *const c_void, cbSize: usize, lpPreviousValue: *mut c_void, lpReturnSize: *mut usize) -> BOOL;
    fn DeleteProcThreadAttributeList(lpAttributeList: *mut c_void);
    fn CreateProcessW(
        lpApplicationName: *const u16,
        lpCommandLine: *mut u16,
        lpProcessAttributes: *const c_void,
        lpThreadAttributes: *const c_void,
        bInheritHandles: BOOL,
        dwCreationFlags: u32,
        lpEnvironment: *const c_void,
        lpCurrentDirectory: *const u16,
        lpStartupInfo: *const STARTUPINFOW,
        lpProcessInformation: *mut PROCESS_INFORMATION,
    ) -> BOOL;
    fn CreateJobObjectW(lpJobAttributes: *const c_void, lpName: *const u16) -> HANDLE;
    fn SetInformationJobObject(hJob: HANDLE, JobObjectInformationClass: i32, lpJobObjectInformation: *const c_void, cbJobObjectInformationLength: u32) -> BOOL;
    fn AssignProcessToJobObject(hJob: HANDLE, hProcess: HANDLE) -> BOOL;
    fn TerminateJobObject(hJob: HANDLE, uExitCode: u32) -> BOOL;
    fn TerminateProcess(hProcess: HANDLE, uExitCode: u32) -> BOOL;
    fn ResumeThread(hThread: HANDLE) -> u32;
    fn WaitForSingleObject(hHandle: HANDLE, dwMilliseconds: u32) -> u32;
    fn GetExitCodeProcess(hProcess: HANDLE, lpExitCode: *mut u32) -> BOOL;
    fn GetModuleHandleW(lpModuleName: *const u16) -> HANDLE;
    fn GetProcAddress(hModule: HANDLE, lpProcName: *const u8) -> *const c_void;
    fn SetConsoleCP(wCodePageID: u32) -> BOOL;
    fn SetConsoleOutputCP(wCodePageID: u32) -> BOOL;
    fn SetConsoleCtrlHandler(HandlerRoutine: Option<unsafe extern "system" fn(u32) -> BOOL>, Add: BOOL) -> BOOL;
    fn GetLastError() -> u32;
}

// The pseudo-console's three calls, looked up at run time: a Windows before 10 1809 has none, and the helper says so
// (the engine then runs the shell on pipes) instead of failing to load.
type CreatePseudoConsoleFn = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HANDLE) -> HRESULT;
type ResizePseudoConsoleFn = unsafe extern "system" fn(HANDLE, COORD) -> HRESULT;
type ClosePseudoConsoleFn = unsafe extern "system" fn(HANDLE);

#[derive(Clone, Copy)]
struct ConPty {
    create: CreatePseudoConsoleFn,
    resize: ResizePseudoConsoleFn,
    close: ClosePseudoConsoleFn,
}

/// A handle moved to another thread. Each one is used by the threads below as the comments there say, and closed once.
#[derive(Clone, Copy)]
struct H(HANDLE);
unsafe impl Send for H {}
unsafe impl Sync for H {}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn load_conpty() -> Option<ConPty> {
    unsafe {
        let k = GetModuleHandleW(wide(OsStr::new("kernel32.dll")).as_ptr());
        if k.is_null() {
            return None;
        }
        let create = GetProcAddress(k, b"CreatePseudoConsole\0".as_ptr());
        let resize = GetProcAddress(k, b"ResizePseudoConsole\0".as_ptr());
        let close = GetProcAddress(k, b"ClosePseudoConsole\0".as_ptr());
        if create.is_null() || resize.is_null() || close.is_null() {
            return None;
        }
        Some(ConPty {
            create: std::mem::transmute::<*const c_void, CreatePseudoConsoleFn>(create),
            resize: std::mem::transmute::<*const c_void, ResizePseudoConsoleFn>(resize),
            close: std::mem::transmute::<*const c_void, ClosePseudoConsoleFn>(close),
        })
    }
}

/// One frame to the engine, whole: stdout's lock keeps frames from two threads apart. False when the engine is gone.
fn send(kind: u8, payload: &[u8]) -> bool {
    let mut out = std::io::stdout().lock();
    out.write_all(&frame::encode(kind, payload)).and_then(|_| out.flush()).is_ok()
}

fn refuse(why: &str) -> i32 {
    send(frame::OUT_REFUSED, why.as_bytes());
    3
}

fn write_all(h: HANDLE, mut data: &[u8]) -> bool {
    while !data.is_empty() {
        let mut wrote = 0u32;
        let n = data.len().min(1 << 16) as u32;
        if unsafe { WriteFile(h, data.as_ptr(), n, &mut wrote, null_mut()) } == 0 || wrote == 0 {
            return false;
        }
        data = &data[wrote as usize..];
    }
    true
}

/// Starts `app` (an absolute path; never searched for) suspended, attached to the pseudo-console `hpc` and in `job`.
/// Its standard handles are the console's: the helper's own pipes to the engine are never inherited (no handle is),
/// and they are named invalid so the new process can't pick up the helper's redirected ones.
fn spawn_suspended(hpc: HANDLE, app: &OsStr, command_line: &str, cwd: Option<&OsStr>, job: HANDLE) -> Result<PROCESS_INFORMATION, String> {
    unsafe {
        let mut size = 0usize;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        if size == 0 {
            return Err(format!("InitializeProcThreadAttributeList: error {}", GetLastError()));
        }
        // u64s, so the list is aligned as Windows wants it.
        let mut list = vec![0u64; size.div_ceil(8)];
        let attrs = list.as_mut_ptr() as *mut c_void;
        if InitializeProcThreadAttributeList(attrs, 1, 0, &mut size) == 0 {
            return Err(format!("InitializeProcThreadAttributeList: error {}", GetLastError()));
        }
        if UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hpc as *const c_void, std::mem::size_of::<HANDLE>(), null_mut(), null_mut()) == 0 {
            let e = GetLastError();
            DeleteProcThreadAttributeList(attrs);
            return Err(format!("UpdateProcThreadAttribute: error {e}"));
        }
        let mut si: STARTUPINFOEXW = std::mem::zeroed();
        si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
        si.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
        si.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
        si.lpAttributeList = attrs;
        let app_w = wide(app);
        let mut cmd_w = wide(OsStr::new(command_line));
        let cwd_w = cwd.map(wide);
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        let ok = CreateProcessW(
            app_w.as_ptr(),
            cmd_w.as_mut_ptr(),
            null(),
            null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
            null(),
            cwd_w.as_ref().map_or(null(), |w| w.as_ptr()),
            &si.StartupInfo,
            &mut pi,
        );
        let e = GetLastError();
        DeleteProcThreadAttributeList(attrs);
        drop(list);
        if ok == 0 {
            return Err(format!("CreateProcess: error {e}"));
        }
        if AssignProcessToJobObject(job, pi.hProcess) == 0 {
            let e = GetLastError();
            TerminateProcess(pi.hProcess, 1);
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return Err(format!("AssignProcessToJobObject: error {e}"));
        }
        Ok(pi)
    }
}

/// The job every process of the terminal runs in: when its last handle closes (the helper ends, however it ends),
/// Windows ends every process still in it, the shell's children and theirs included.
fn kill_on_close_job() -> Result<HANDLE, String> {
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(format!("CreateJobObject: error {}", GetLastError()));
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let len = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        if SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, &info as *const _ as *const c_void, len) == 0 {
            let e = GetLastError();
            CloseHandle(job);
            return Err(format!("SetInformationJobObject: error {e}"));
        }
        Ok(job)
    }
}

pub fn run() -> i32 {
    let argv: Option<Vec<String>> = std::env::args_os().skip(1).map(|a| a.into_string().ok()).collect();
    let Some(argv) = argv else { return refuse("an argument isn't valid Unicode") };
    match args::parse(&argv) {
        Ok(Mode::Utf8Console) => unsafe {
            // Run on the new console only (the helper starts itself this way): its code pages become UTF-8.
            if SetConsoleCP(CP_UTF8) != 0 && SetConsoleOutputCP(CP_UTF8) != 0 { 0 } else { 1 }
        },
        Ok(Mode::Run(r)) => terminal(r),
        Err(why) => refuse(&why),
    }
}

/// The helper's own Ctrl-C and Ctrl-Break, from whatever console it was started on: taken and ignored. Only the
/// shell's console delivers them to the shell.
unsafe extern "system" fn swallow_ctrl(_event: u32) -> BOOL {
    1
}

fn terminal(r: Run) -> i32 {
    // Ctrl-C reaches a process only when it doesn't ignore it, and that setting is inherited: a helper started in a new
    // process group (as a spawner may start it) would pass the ignore on to the shell, so 0x03 typed into the console
    // would never interrupt anything. The helper restores normal Ctrl-C processing, which the shell inherits, and
    // keeps its own Ctrl-C off with a handler of its own (a handler is not inherited).
    unsafe {
        SetConsoleCtrlHandler(None, 0);
        SetConsoleCtrlHandler(Some(swallow_ctrl), 1);
    }
    let Some(api) = load_conpty() else {
        return refuse("this Windows has no pseudo-console (ConPTY needs Windows 10 version 1809 or later)");
    };
    unsafe {
        // Two pipes: the console reads the user's input from the first, and writes its output into the second.
        let (mut in_read, mut in_write, mut out_read, mut out_write) = (null_mut(), null_mut(), null_mut(), null_mut());
        if CreatePipe(&mut in_read, &mut in_write, null(), 0) == 0 || CreatePipe(&mut out_read, &mut out_write, null(), 0) == 0 {
            return refuse(&format!("CreatePipe: error {}", GetLastError()));
        }
        let mut hpc: HANDLE = null_mut();
        let hr = (api.create)(COORD { X: r.cols as i16, Y: r.rows as i16 }, in_read, out_write, 0, &mut hpc);
        // The console holds its own copies of its two ends.
        CloseHandle(in_read);
        CloseHandle(out_write);
        if hr < 0 {
            return refuse(&format!("CreatePseudoConsole failed (0x{:08x})", hr as u32));
        }
        let job = match kill_on_close_job() {
            Ok(j) => j,
            Err(e) => return refuse(&e),
        };
        let command_line = args::command_line(&r.program, &r.args);
        let shell = match spawn_suspended(hpc, OsStr::new(&r.program), &command_line, Some(OsStr::new(&r.cwd)), job) {
            Ok(pi) => pi,
            Err(e) => return refuse(&format!("the shell didn't start: {e}")),
        };
        // UTF-8 on the console before the shell runs: the helper itself, started on the same console with
        // --utf8-console, sets its input and output code pages to 65001 and ends (in the job, waited for).
        if let Ok(me) = std::env::current_exe() {
            let line = args::command_line(&me.to_string_lossy(), &["--utf8-console".to_string()]);
            if let Ok(cp) = spawn_suspended(hpc, me.as_os_str(), &line, None, job) {
                ResumeThread(cp.hThread);
                if WaitForSingleObject(cp.hProcess, 5_000) != WAIT_OBJECT_0 {
                    TerminateProcess(cp.hProcess, 1);
                }
                CloseHandle(cp.hThread);
                CloseHandle(cp.hProcess);
            }
        }
        ResumeThread(shell.hThread);
        CloseHandle(shell.hThread);
        if !send(frame::OUT_READY, &shell.dwProcessId.to_be_bytes()) {
            TerminateJobObject(job, 1);
            return 0;
        }

        // The console's output, relayed as it comes. `out_read` is this thread's alone.
        let (drained_tx, drained_rx) = mpsc::channel::<()>();
        let out = H(out_read);
        std::thread::spawn(move || {
            let out = out;
            let mut buf = vec![0u8; 1 << 16];
            loop {
                let mut n = 0u32;
                if ReadFile(out.0, buf.as_mut_ptr(), buf.len() as u32, &mut n, null_mut()) == 0 || n == 0 {
                    break;
                }
                if !send(frame::OUT_DATA, &buf[..n as usize]) {
                    break;
                }
            }
            let _ = drained_tx.send(());
        });

        // The engine's frames: typed bytes to the console's input, sizes to the console. When the engine's stream
        // ends (it closed the terminal, or went away) or breaks, the shell's whole tree ends and so does the helper.
        let (input, console, jobh) = (H(in_write), H(hpc), H(job));
        std::thread::spawn(move || {
            let (input, console, jobh) = (input, console, jobh);
            let mut stdin = std::io::stdin().lock();
            loop {
                match frame::read_input(&mut stdin) {
                    Ok(Some(Input::Data(d))) => {
                        // A console that is gone takes nothing more; the shell's exit is reported by the main thread.
                        let _ = write_all(input.0, &d);
                    }
                    Ok(Some(Input::Resize { cols, rows })) => {
                        (api.resize)(console.0, COORD { X: cols as i16, Y: rows as i16 });
                    }
                    Ok(None) | Err(_) => {
                        TerminateJobObject(jobh.0, 1);
                        std::process::exit(0);
                    }
                }
            }
        });

        WaitForSingleObject(shell.hProcess, INFINITE);
        let mut code = 0u32;
        GetExitCodeProcess(shell.hProcess, &mut code);
        CloseHandle(shell.hProcess);
        // What the shell left running ends with it, as a terminal's hang-up ends it.
        TerminateJobObject(job, 1);
        // Closing the console flushes its last output into the pipe and closes it; the reader drains it meanwhile (on
        // older Windows the close waits for that). The exit is reported after the last output, or after 5 s at most.
        let console = H(hpc);
        std::thread::spawn(move || {
            let console = console;
            (api.close)(console.0);
        });
        let _ = drained_rx.recv_timeout(Duration::from_secs(5));
        send(frame::OUT_EXIT, &code.to_be_bytes());
        0
    }
}
