//! WinFsp's C API as this helper uses it, declared here (lane WM, the controller's ruling of 12-02: no third-party
//! binding; only WinFsp's own DLL, `winfsp-x64.dll` or `winfsp-a64.dll`, loaded at run time from the folder WinFsp's
//! installer records). Nothing of WinFsp is compiled into this binary: no header, no import library. The structures
//! below are written from WinFsp's published interface (`inc/winfsp/fsctl.h`, `inc/winfsp/winfsp.h`, version 2.2),
//! with their sizes checked against the sizes those headers assert.
//!
//! The few Win32 calls the helper makes are declared here too (kernel32, advapi32), so no crate is added.
#![allow(non_snake_case, non_camel_case_types, dead_code, clippy::upper_case_acronyms)]
use std::ffi::c_void;

pub type NTSTATUS = i32;
pub type HANDLE = *mut c_void;
pub type PVOID = *mut c_void;
pub type PWSTR = *mut u16;
pub type BOOL = i32;

pub const STATUS_SUCCESS: NTSTATUS = 0;
pub const STATUS_BUFFER_OVERFLOW: NTSTATUS = 0x8000_0005u32 as i32;
pub const STATUS_INVALID_PARAMETER: NTSTATUS = 0xC000_000Du32 as i32;
pub const STATUS_END_OF_FILE: NTSTATUS = 0xC000_0011u32 as i32;
pub const STATUS_ACCESS_DENIED: NTSTATUS = 0xC000_0022u32 as i32;
pub const STATUS_OBJECT_NAME_INVALID: NTSTATUS = 0xC000_0033u32 as i32;
pub const STATUS_OBJECT_NAME_NOT_FOUND: NTSTATUS = 0xC000_0034u32 as i32;
pub const STATUS_OBJECT_NAME_COLLISION: NTSTATUS = 0xC000_0035u32 as i32;
pub const STATUS_OBJECT_PATH_NOT_FOUND: NTSTATUS = 0xC000_003Au32 as i32;
pub const STATUS_DISK_FULL: NTSTATUS = 0xC000_007Fu32 as i32;
pub const STATUS_MEDIA_WRITE_PROTECTED: NTSTATUS = 0xC000_00A2u32 as i32;
pub const STATUS_IO_TIMEOUT: NTSTATUS = 0xC000_00B5u32 as i32;
pub const STATUS_FILE_IS_A_DIRECTORY: NTSTATUS = 0xC000_00BAu32 as i32;
pub const STATUS_NOT_SUPPORTED: NTSTATUS = 0xC000_00BBu32 as i32;
pub const STATUS_UNEXPECTED_IO_ERROR: NTSTATUS = 0xC000_00E9u32 as i32;
pub const STATUS_DIRECTORY_NOT_EMPTY: NTSTATUS = 0xC000_0101u32 as i32;
pub const STATUS_TOO_MANY_OPENED_FILES: NTSTATUS = 0xC000_011Fu32 as i32;
pub const STATUS_INSUFFICIENT_RESOURCES: NTSTATUS = 0xC000_009Au32 as i32;
pub const STATUS_NOT_A_DIRECTORY: NTSTATUS = 0xC000_0103u32 as i32;
pub const STATUS_INVALID_DEVICE_REQUEST: NTSTATUS = 0xC000_0010u32 as i32;

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x1;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
pub const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x20;
pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
pub const FILE_DIRECTORY_FILE: u32 = 0x1;
/// `Cleanup`'s flag: the file is to be deleted (FspCleanupDelete).
pub const FSP_CLEANUP_DELETE: u32 = 0x01;

/// `FSP_FSCTL_VOLUME_PARAMS` (504 bytes), built field by field at the offsets fsctl.h gives.
#[repr(C, align(8))]
pub struct VolumeParams(pub [u8; 504]);

impl VolumeParams {
    pub fn new() -> Self {
        let mut p = VolumeParams([0u8; 504]);
        p.u16(0, 504);
        p
    }
    pub fn u16(&mut self, at: usize, v: u16) {
        self.0[at..at + 2].copy_from_slice(&v.to_le_bytes());
    }
    pub fn u32(&mut self, at: usize, v: u32) {
        self.0[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }
    pub fn u64(&mut self, at: usize, v: u64) {
        self.0[at..at + 8].copy_from_slice(&v.to_le_bytes());
    }
    pub fn wstr(&mut self, at: usize, chars: usize, v: &str) {
        for (i, c) in v.encode_utf16().take(chars - 1).enumerate() {
            self.u16(at + i * 2, c);
        }
    }
}
// V0 offsets.
pub const VP_SECTOR_SIZE: usize = 2;
pub const VP_SECTORS_PER_AU: usize = 4;
pub const VP_MAX_COMPONENT: usize = 6;
pub const VP_CREATION_TIME: usize = 8;
pub const VP_SERIAL: usize = 16;
pub const VP_IRP_TIMEOUT: usize = 24;
pub const VP_IRP_CAPACITY: usize = 28;
pub const VP_FILE_INFO_TIMEOUT: usize = 32;
pub const VP_FLAGS: usize = 36;
pub const VP_PREFIX: usize = 40;
pub const VP_FS_NAME: usize = 424;
// V1 offsets.
pub const VP_V1_FLAGS: usize = 456;
pub const VP_DIR_INFO_TIMEOUT: usize = 464;
pub const VP_SECURITY_TIMEOUT: usize = 468;
// V0 flag bits (in the order fsctl.h declares them).
pub const F_CASE_PRESERVED_NAMES: u32 = 1 << 1;
pub const F_UNICODE_ON_DISK: u32 = 1 << 2;
pub const F_PERSISTENT_ACLS: u32 = 1 << 3;
pub const F_POST_CLEANUP_WHEN_MODIFIED_ONLY: u32 = 1 << 10;
pub const F_UM_FILE_CONTEXT_IS_USER_CONTEXT2: u32 = 1 << 16;
// V1 flag bits.
pub const F1_DIR_INFO_TIMEOUT_VALID: u32 = 1 << 1;
pub const F1_SECURITY_TIMEOUT_VALID: u32 = 1 << 2;

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct FileInfo {
    pub FileAttributes: u32,
    pub ReparseTag: u32,
    pub AllocationSize: u64,
    pub FileSize: u64,
    pub CreationTime: u64,
    pub LastAccessTime: u64,
    pub LastWriteTime: u64,
    pub ChangeTime: u64,
    pub IndexNumber: u64,
    pub HardLinks: u32,
    pub EaSize: u32,
}
const _: () = assert!(std::mem::size_of::<FileInfo>() == 72);

#[repr(C)]
pub struct VolumeInfo {
    pub TotalSize: u64,
    pub FreeSize: u64,
    pub VolumeLabelLength: u16,
    pub VolumeLabel: [u16; 32],
}
const _: () = assert!(std::mem::size_of::<VolumeInfo>() == 88);

/// `FSP_FSCTL_DIR_INFO`: 104 bytes before the name.
pub const DIR_INFO_HEADER: usize = 104;

/// `FSP_FILE_SYSTEM_INTERFACE`: 64 function pointers; the helper fills the slots it implements.
#[repr(C)]
pub struct Interface(pub [usize; 64]);
pub const I_GET_VOLUME_INFO: usize = 0;
pub const I_GET_SECURITY_BY_NAME: usize = 2;
pub const I_CREATE: usize = 3;
pub const I_OPEN: usize = 4;
pub const I_OVERWRITE: usize = 5;
pub const I_CLEANUP: usize = 6;
pub const I_CLOSE: usize = 7;
pub const I_READ: usize = 8;
pub const I_WRITE: usize = 9;
pub const I_FLUSH: usize = 10;
pub const I_GET_FILE_INFO: usize = 11;
pub const I_SET_BASIC_INFO: usize = 12;
pub const I_SET_FILE_SIZE: usize = 13;
pub const I_CAN_DELETE: usize = 14;
pub const I_RENAME: usize = 15;
pub const I_GET_SECURITY: usize = 16;
pub const I_SET_SECURITY: usize = 17;
pub const I_READ_DIRECTORY: usize = 18;
const _: () = assert!(std::mem::size_of::<Interface>() == 64 * std::mem::size_of::<usize>());

/// `FSP_FILE_SYSTEM`: opaque here but for `VolumeName` (offset 16, 256 WCHARs), which the helper reads after the
/// mount to check where its junction points.
pub type FileSystem = c_void;
pub const FS_VOLUME_NAME_OFFSET: usize = 16;
pub const FS_VOLUME_NAME_CHARS: usize = 256;

/// `FSP_FILE_SYSTEM_OPERATION_CONTEXT`: the request being served; `Req.Create.AccessToken` is at offset 40 of the
/// request (Version, Size, Kind, Hint: 16 bytes; then CreateOptions, FileAttributes, the security descriptor's buffer,
/// AllocationSize), the low 32 bits a token handle valid in this process during the call.
#[repr(C)]
pub struct OperationContext {
    pub Request: *const u8,
    pub Response: *mut u8,
}
pub const REQ_CREATE_ACCESS_TOKEN: usize = 40;
/// The request kinds (WinFsp's fsctl.h, in order from Reserved, 0): a Create, and a SetInformation.
pub const KIND_CREATE: u32 = 1;
pub const KIND_SET_INFORMATION: u32 = 8;
/// A SetInformation request: `UserContext`, `UserContext2`, then `FileInformationClass` at 32 and its `Info` union at
/// 40; a rename's `Info.Rename` is its new name's buffer (4 bytes) and then, at 48, the renamer's `AccessToken`.
pub const REQ_SET_INFORMATION_CLASS: usize = 32;
pub const REQ_RENAME_ACCESS_TOKEN: usize = 48;
pub const FILE_RENAME_INFORMATION_CLASS: u32 = 10;
pub const FILE_RENAME_INFORMATION_EX_CLASS: u32 = 65;
/// The rest of `Req.Create` an open's look-ahead reads (WinFsp's fsctl.h): `CreateOptions` (the disposition in its high
/// 8 bits, the options in the low 24), `DesiredAccess` after the access token, and the flags word after `ShareAccess` and
/// the `Ea` buffer (`OpenTargetDirectory` is its bit 4).
pub const REQ_CREATE_OPTIONS: usize = 16;
pub const REQ_CREATE_DESIRED_ACCESS: usize = 48;
pub const REQ_CREATE_FLAGS: usize = 64;
pub const REQ_CREATE_OPEN_TARGET_DIRECTORY: u32 = 1 << 4;
pub const FILE_READ_DATA: u32 = 0x1;
pub const GENERIC_READ: u32 = 0x8000_0000;
pub const GENERIC_ALL: u32 = 0x1000_0000;
/// The request's `Hint` (Version, Size, Kind come first): a pending request's answer carries it back.
pub const REQ_HINT: usize = 8;
pub const REQ_KIND: usize = 4;
/// `FSP_FSCTL_TRANSACT_RSP`: 24 bytes of header (Version, Size, Kind, Hint, IoStatus{Information, Status}), then the
/// response union (its largest member, Create's, 104 bytes): 128 in all. A write's FileInfo is the union's first field.
pub const RSP_SIZE: usize = 128;
pub const RSP_WRITE_FILE_INFO: usize = 24;
pub const STATUS_PENDING: NTSTATUS = 0x0000_0103;
/// The Create response's flags word (DisableCache is bit 0).
pub const RSP_CREATE_FLAGS: usize = 124;

pub type FnCreate = unsafe extern "C" fn(PWSTR, *const VolumeParams, *const Interface, *mut *mut FileSystem) -> NTSTATUS;
pub type FnDelete = unsafe extern "C" fn(*mut FileSystem);
pub type FnSetMountPointEx = unsafe extern "C" fn(*mut FileSystem, PWSTR, PVOID) -> NTSTATUS;
pub type FnRemoveMountPoint = unsafe extern "C" fn(*mut FileSystem);
pub type FnStartDispatcher = unsafe extern "C" fn(*mut FileSystem, u32) -> NTSTATUS;
pub type FnStopDispatcher = unsafe extern "C" fn(*mut FileSystem);
pub type FnAddDirInfo = unsafe extern "C" fn(*mut u8, PVOID, u32, *mut u32) -> u8;
pub type FnGetOperationContext = unsafe extern "C" fn() -> *mut OperationContext;
pub type FnSendResponse = unsafe extern "C" fn(*mut FileSystem, *mut u8);
pub type FnNotifyBegin = unsafe extern "C" fn(*mut FileSystem, u32) -> NTSTATUS;
pub type FnNotifyEnd = unsafe extern "C" fn(*mut FileSystem) -> NTSTATUS;
pub type FnNotify = unsafe extern "C" fn(*mut FileSystem, *mut u8, usize) -> NTSTATUS;
/// `FSP_FSCTL_NOTIFY_INFO`: Size (u16) at 0, Filter at 4, Action at 8, the file name from 12.
pub const NOTIFY_HEADER: usize = 12;
pub const FILE_NOTIFY_CHANGE_SIZE: u32 = 0x8;
pub const FILE_NOTIFY_CHANGE_LAST_WRITE: u32 = 0x10;
pub const FILE_ACTION_MODIFIED: u32 = 3;
pub const STATUS_CANT_WAIT: NTSTATUS = 0xC000_00D8u32 as i32;
/// "The network is busy" (ERROR_NETWORK_BUSY): the other computer answers slowly and too many requests wait on it.
pub const STATUS_NETWORK_BUSY: NTSTATUS = 0xC000_00BFu32 as i32;

pub struct WinFsp {
    pub create: FnCreate,
    pub delete: FnDelete,
    pub set_mount_point_ex: FnSetMountPointEx,
    pub remove_mount_point: FnRemoveMountPoint,
    pub start_dispatcher: FnStartDispatcher,
    pub stop_dispatcher: FnStopDispatcher,
    pub add_dir_info: FnAddDirInfo,
    pub get_operation_context: FnGetOperationContext,
    pub send_response: FnSendResponse,
    pub notify_begin: FnNotifyBegin,
    pub notify_end: FnNotifyEnd,
    pub notify: FnNotify,
    pub dll: String,
}

#[link(name = "kernel32")]
extern "system" {
    pub fn LoadLibraryExW(name: *const u16, file: HANDLE, flags: u32) -> HANDLE;
    pub fn GetProcAddress(module: HANDLE, name: *const u8) -> PVOID;
    pub fn CreateFileW(name: *const u16, access: u32, share: u32, sa: PVOID, disposition: u32, flags: u32, template: HANDLE) -> HANDLE;
    pub fn CloseHandle(h: HANDLE) -> BOOL;
    pub fn SetFileInformationByHandle(h: HANDLE, class: u32, info: PVOID, len: u32) -> BOOL;
    pub fn GetFileInformationByHandle(h: HANDLE, info: *mut ByHandleFileInformation) -> BOOL;
    pub fn GetFileAttributesW(name: *const u16) -> u32;
    pub fn DeviceIoControl(h: HANDLE, code: u32, inb: PVOID, inl: u32, outb: PVOID, outl: u32, ret: *mut u32, ov: PVOID) -> BOOL;
    pub fn GetLastError() -> u32;
    pub fn LocalFree(p: PVOID) -> PVOID;
    pub fn GetCurrentProcess() -> HANDLE;
}

#[link(name = "ntdll")]
extern "system" {
    pub fn NtCreateFile(h: *mut HANDLE, access: u32, oa: *mut ObjectAttributes, iosb: *mut [usize; 2], alloc: *mut i64, attrs: u32, share: u32, disposition: u32, options: u32, ea: PVOID, ealen: u32) -> NTSTATUS;
    pub fn NtOpenDirectoryObject(h: *mut HANDLE, access: u32, oa: *mut ObjectAttributes) -> NTSTATUS;
    pub fn NtQueryDirectoryObject(h: HANDLE, buf: PVOID, len: u32, single: u8, restart: u8, context: *mut u32, ret: *mut u32) -> NTSTATUS;
}
pub const DIRECTORY_QUERY: u32 = 0x1;
pub const DIRECTORY_TRAVERSE: u32 = 0x2;
pub const STATUS_MORE_ENTRIES: NTSTATUS = 0x0000_0105;

#[repr(C)]
pub struct UnicodeString {
    pub Length: u16,
    pub MaximumLength: u16,
    pub Buffer: *mut u16,
}

#[repr(C)]
pub struct ObjectAttributes {
    pub Length: u32,
    pub RootDirectory: HANDLE,
    pub ObjectName: *mut UnicodeString,
    pub Attributes: u32,
    pub SecurityDescriptor: PVOID,
    pub SecurityQualityOfService: PVOID,
}

pub const OBJ_CASE_INSENSITIVE: u32 = 0x40;
pub const FILE_OPEN: u32 = 1;
pub const FILE_CREATE: u32 = 2;
pub const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
pub const FILE_OPEN_REPARSE_POINT_OPT: u32 = 0x0020_0000;
pub const FILE_DELETE_ON_CLOSE: u32 = 0x1000;
/// FileDispositionInfo (FILE_DISPOSITION_INFO: one BOOLEAN, DeleteFile).
pub const FILE_DISPOSITION_INFO_CLASS: u32 = 4;
pub const FILE_LIST_DIRECTORY: u32 = 0x1;
pub const FILE_TRAVERSE: u32 = 0x20;
pub const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
pub const DELETE: u32 = 0x1_0000;
pub const READ_CONTROL: u32 = 0x2_0000;
pub const SYNCHRONIZE: u32 = 0x10_0000;
pub const FILE_SHARE_DELETE: u32 = 4;
pub const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
pub const TOKEN_GROUPS_CLASS: u32 = 2;
pub const SE_GROUP_LOGON_ID: u32 = 0xC000_0000;
pub const SE_FILE_OBJECT: u32 = 1;
pub const OWNER_SECURITY_INFORMATION: u32 = 1;
pub const TOKEN_QUERY: u32 = 8;
pub const DACL_SECURITY_INFORMATION: u32 = 4;
pub const WRITE_DAC: u32 = 0x4_0000;

#[link(name = "advapi32")]
extern "system" {
    pub fn GetSecurityInfo(h: HANDLE, ty: u32, info: u32, owner: *mut PVOID, group: *mut PVOID, dacl: *mut PVOID, sacl: *mut PVOID, sd: *mut PVOID) -> u32;
    pub fn OpenProcessToken(p: HANDLE, access: u32, tok: *mut HANDLE) -> BOOL;
    pub fn EqualSid(a: PVOID, b: PVOID) -> BOOL;
    pub fn GetKernelObjectSecurity(h: HANDLE, info: u32, sd: PVOID, len: u32, needed: *mut u32) -> BOOL;
    pub fn SetKernelObjectSecurity(h: HANDLE, info: u32, sd: PVOID) -> BOOL;
    pub fn ConvertSecurityDescriptorToStringSecurityDescriptorW(sd: PVOID, rev: u32, info: u32, out: *mut *mut u16, len: *mut u32) -> BOOL;
    pub fn RegGetValueW(key: HANDLE, sub: *const u16, value: *const u16, flags: u32, ty: *mut u32, data: PVOID, len: *mut u32) -> i32;
    pub fn ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl: *const u16, rev: u32, sd: *mut PVOID, len: *mut u32) -> BOOL;
    pub fn GetTokenInformation(token: HANDLE, class: u32, info: PVOID, len: u32, ret: *mut u32) -> BOOL;
    pub fn ConvertSidToStringSidW(sid: PVOID, out: *mut *mut u16) -> BOOL;
    pub fn GetSecurityDescriptorLength(sd: PVOID) -> u32;
    pub fn OpenSCManagerW(machine: *const u16, db: *const u16, access: u32) -> HANDLE;
    pub fn OpenServiceW(scm: HANDLE, name: *const u16, access: u32) -> HANDLE;
    pub fn StartServiceW(svc: HANDLE, argc: u32, argv: *const *const u16) -> BOOL;
    pub fn CloseServiceHandle(h: HANDLE) -> BOOL;
    pub fn QueryServiceObjectSecurity(svc: HANDLE, info: u32, sd: PVOID, len: u32, needed: *mut u32) -> BOOL;
    pub fn SetServiceObjectSecurity(svc: HANDLE, info: u32, sd: PVOID) -> BOOL;
    pub fn RegCreateKeyExW(key: HANDLE, sub: *const u16, reserved: u32, class: *mut u16, options: u32, sam: u32, sa: PVOID, out: *mut HANDLE, disp: *mut u32) -> i32;
    pub fn RegSetValueExW(key: HANDLE, name: *const u16, reserved: u32, ty: u32, data: *const u8, len: u32) -> i32;
    pub fn RegCloseKey(key: HANDLE) -> i32;
    pub fn RegDeleteKeyValueW(key: HANDLE, sub: *const u16, value: *const u16) -> i32;
    pub fn RegOpenKeyExW(key: HANDLE, sub: *const u16, options: u32, sam: u32, out: *mut HANDLE) -> i32;
    pub fn RegEnumKeyExW(key: HANDLE, index: u32, name: *mut u16, len: *mut u32, reserved: *mut u32, class: *mut u16, class_len: *mut u32, time: PVOID) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    pub fn SetProcessMitigationPolicy(policy: u32, buf: PVOID, len: usize) -> BOOL;
    pub fn CreateJobObjectW(sa: PVOID, name: *const u16) -> HANDLE;
    pub fn SetInformationJobObject(job: HANDLE, class: u32, info: PVOID, len: u32) -> BOOL;
    pub fn AssignProcessToJobObject(job: HANDLE, process: HANDLE) -> BOOL;
}
// PROCESS_MITIGATION_POLICY values and the job's extended limits (JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 144 bytes:
// LimitFlags at 16, ActiveProcessLimit at 40, ProcessMemoryLimit at 112).
pub const MITIGATION_DYNAMIC_CODE: u32 = 2;
pub const MITIGATION_STRICT_HANDLE_CHECK: u32 = 3;
pub const MITIGATION_EXTENSION_POINT_DISABLE: u32 = 6;
pub const MITIGATION_FONT_DISABLE: u32 = 9;
pub const MITIGATION_IMAGE_LOAD: u32 = 10;
pub const JOB_EXTENDED_LIMITS: u32 = 9;
pub const JOB_LIMIT_ACTIVE_PROCESS: u32 = 0x8;
pub const JOB_LIMIT_PROCESS_MEMORY: u32 = 0x100;
pub const JOB_LIMIT_DIE_ON_UNHANDLED_EXCEPTION: u32 = 0x400;

#[link(name = "authz")]
extern "system" {
    pub fn AuthzInitializeResourceManager(flags: u32, check: PVOID, compute: PVOID, free: PVOID, name: *const u16, rm: *mut HANDLE) -> BOOL;
    pub fn AuthzInitializeContextFromSid(flags: u32, sid: PVOID, rm: HANDLE, expiration: *mut i64, identifier: u64, dynamic: PVOID, ctx: *mut HANDLE) -> BOOL;
    pub fn AuthzAccessCheck(flags: u32, ctx: HANDLE, request: *mut AuthzRequest, audit: HANDLE, sd: PVOID, extra: *mut PVOID, extra_count: u32, reply: *mut AuthzReply, results: *mut HANDLE) -> BOOL;
    pub fn AuthzFreeContext(ctx: HANDLE) -> BOOL;
    pub fn AuthzFreeResourceManager(rm: HANDLE) -> BOOL;
}
#[repr(C)]
pub struct AuthzRequest {
    pub desired: u32,
    pub principal_self: PVOID,
    pub object_types: PVOID,
    pub object_types_len: u32,
    pub optional: PVOID,
}
#[repr(C)]
pub struct AuthzReply {
    pub results: u32,
    pub granted: *mut u32,
    pub sacl: *mut u32,
    pub error: *mut u32,
}
pub const AUTHZ_RM_FLAG_NO_AUDIT: u32 = 1;
pub const MAXIMUM_ALLOWED: u32 = 0x0200_0000;
pub const GROUP_SECURITY_INFORMATION: u32 = 2;

#[link(name = "advapi32")]
extern "system" {
    pub fn ConvertStringSidToSidW(s: *const u16, sid: *mut PVOID) -> BOOL;
}

#[link(name = "netapi32")]
extern "system" {
    pub fn NetUserGetLocalGroups(server: *const u16, user: *const u16, level: u32, flags: u32, buf: *mut *mut u8, pref: u32, read: *mut u32, total: *mut u32) -> u32;
    pub fn NetApiBufferFree(buf: PVOID) -> u32;
}
pub const LG_INCLUDE_INDIRECT: u32 = 1;
pub const KEY_READ: u32 = 0x20019;
pub const KEY_WOW64_32KEY: u32 = 0x200;
pub const TOKEN_GROUPS_SIDS: u32 = 2;

pub const SC_MANAGER_CONNECT: u32 = 0x1;
pub const SERVICE_QUERY_STATUS: u32 = 0x4;
pub const SERVICE_START: u32 = 0x10;
/// Every right on a service (SERVICE_ALL_ACCESS).
pub const SERVICE_ALL: u32 = 0xF01FF;
pub const ERROR_SERVICE_ALREADY_RUNNING: u32 = 1056;
pub const ERROR_SERVICE_DOES_NOT_EXIST: u32 = 1060;
/// Every right on a file or device (FILE_ALL_ACCESS).
pub const FILE_ALL: u32 = 0x1F01FF;
pub const KEY_SET_VALUE: u32 = 0x2;
pub const KEY_WOW64_64KEY: u32 = 0x100;
pub const REG_BINARY: u32 = 3;
pub const RRF_RT_REG_BINARY: u32 = 0x8;

#[repr(C)]
#[derive(Default)]
pub struct ByHandleFileInformation {
    pub dwFileAttributes: u32,
    pub ftCreationTime: [u32; 2],
    pub ftLastAccessTime: [u32; 2],
    pub ftLastWriteTime: [u32; 2],
    pub dwVolumeSerialNumber: u32,
    pub nFileSizeHigh: u32,
    pub nFileSizeLow: u32,
    pub nNumberOfLinks: u32,
    pub nFileIndexHigh: u32,
    pub nFileIndexLow: u32,
}

pub const HKEY_LOCAL_MACHINE: HANDLE = 0x8000_0002usize as HANDLE;
pub const RRF_RT_REG_SZ: u32 = 0x2;
pub const RRF_SUBKEY_WOW6432KEY: u32 = 0x20000;
pub const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
pub const INVALID_FILE_ATTRIBUTES: u32 = 0xFFFF_FFFF;
pub const FILE_READ_ATTRIBUTES: u32 = 0x80;
pub const FILE_SHARE_READ: u32 = 1;
pub const FILE_SHARE_WRITE: u32 = 2;
pub const OPEN_EXISTING: u32 = 3;
pub const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
pub const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00A8;
pub const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
pub const TOKEN_USER_CLASS: u32 = 1;
pub const LOAD_WITH_ALTERED_SEARCH_PATH: u32 = 0x8;

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn from_wide(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let mut n = 0;
    unsafe {
        while *p.add(n) != 0 {
            n += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
    }
}

/// WinFsp's install folder, as its installer records it (the 32-bit view on a 64-bit system).
fn install_dir() -> Result<String, String> {
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, wide("SOFTWARE\\WinFsp").as_ptr(), wide("InstallDir").as_ptr(), RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY, std::ptr::null_mut(), buf.as_mut_ptr() as PVOID, &mut len)
    };
    if r != 0 {
        return Err(format!("WinFsp isn't installed (its install folder isn't recorded: {r})"));
    }
    Ok(from_wide(buf.as_ptr()))
}

/// Loads WinFsp's DLL for this machine's architecture, by full path, and the functions the helper calls.
pub fn load() -> Result<WinFsp, String> {
    let arch = if cfg!(target_arch = "aarch64") { "a64" } else { "x64" };
    let dir = install_dir()?;
    let dll = format!("{}bin\\winfsp-{arch}.dll", if dir.ends_with('\\') { dir.clone() } else { format!("{dir}\\") });
    let h = unsafe { LoadLibraryExW(wide(&dll).as_ptr(), std::ptr::null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH) };
    if h.is_null() {
        return Err(format!("{dll} couldn't be loaded (error {})", unsafe { GetLastError() }));
    }
    let get = |name: &str| -> Result<PVOID, String> {
        let c = std::ffi::CString::new(name).unwrap();
        let p = unsafe { GetProcAddress(h, c.as_ptr() as *const u8) };
        if p.is_null() { Err(format!("{dll} has no {name}")) } else { Ok(p) }
    };
    unsafe {
        Ok(WinFsp {
            create: std::mem::transmute::<PVOID, FnCreate>(get("FspFileSystemCreate")?),
            delete: std::mem::transmute::<PVOID, FnDelete>(get("FspFileSystemDelete")?),
            set_mount_point_ex: std::mem::transmute::<PVOID, FnSetMountPointEx>(get("FspFileSystemSetMountPointEx")?),
            remove_mount_point: std::mem::transmute::<PVOID, FnRemoveMountPoint>(get("FspFileSystemRemoveMountPoint")?),
            start_dispatcher: std::mem::transmute::<PVOID, FnStartDispatcher>(get("FspFileSystemStartDispatcher")?),
            stop_dispatcher: std::mem::transmute::<PVOID, FnStopDispatcher>(get("FspFileSystemStopDispatcher")?),
            add_dir_info: std::mem::transmute::<PVOID, FnAddDirInfo>(get("FspFileSystemAddDirInfo")?),
            get_operation_context: std::mem::transmute::<PVOID, FnGetOperationContext>(get("FspFileSystemGetOperationContext")?),
            send_response: std::mem::transmute::<PVOID, FnSendResponse>(get("FspFileSystemSendResponse")?),
            notify_begin: std::mem::transmute::<PVOID, FnNotifyBegin>(get("FspFileSystemNotifyBegin")?),
            notify_end: std::mem::transmute::<PVOID, FnNotifyEnd>(get("FspFileSystemNotifyEnd")?),
            notify: std::mem::transmute::<PVOID, FnNotify>(get("FspFileSystemNotify")?),
            dll,
        })
    }
}
