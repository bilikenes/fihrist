//! NTFS change journal (USN journal), read without administrator rights.
//!
//! Windows records every create, delete and rename on an NTFS volume in this journal. Ordinary
//! users may read it through `FSCTL_READ_UNPRIVILEGED_USN_JOURNAL`: file names are withheld, but
//! each record names the folder the change happened in, and that folder's path can be looked up
//! with `OpenFileById`. That is all the index needs: at startup only those folders are read
//! again, instead of the whole drive.

use rayon::prelude::*;
use std::{
    collections::HashSet,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_DESCRIPTOR, FILE_ID_DESCRIPTOR_0, FILE_NAME_NORMALIZED,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FileIdType, GETFINALPATHNAMEBYHANDLE_FLAGS, GetFinalPathNameByHandleW, OPEN_EXISTING,
    OpenFileById, VOLUME_NAME_DOS,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::System::Ioctl::{
    FSCTL_QUERY_USN_JOURNAL, FSCTL_READ_UNPRIVILEGED_USN_JOURNAL, READ_USN_JOURNAL_DATA_V1, USN_JOURNAL_DATA_V0,
};
use windows::core::PCWSTR;

/// A point in a volume's journal. Everything before `usn` is already in the index.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Position {
    pub journal: u64,
    pub usn: i64,
}

const FILE_CREATE: u32 = 0x100;
const FILE_DELETE: u32 = 0x200;
const RENAME_OLD_NAME: u32 = 0x1000;
const RENAME_NEW_NAME: u32 = 0x2000;
/// Only changes to names matter; content changes are ignored.
const NAME_CHANGES: u32 = FILE_CREATE | FILE_DELETE | RENAME_OLD_NAME | RENAME_NEW_NAME;

struct Handle(HANDLE);

// The handle is only used for read-only lookups, which Windows allows from any thread.
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

/// A handle to the drive's root folder. Opening the volume itself needs administrator rights,
/// but journal queries work on any folder of the volume.
fn open_root(root: &Path) -> Option<Handle> {
    let path = wide(root);
    let handle = unsafe {
        CreateFileW(
            PCWSTR(path.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    };
    handle.ok().map(Handle)
}

fn query(handle: &Handle) -> Option<USN_JOURNAL_DATA_V0> {
    let mut data = USN_JOURNAL_DATA_V0::default();
    let mut returned = 0u32;
    unsafe {
        DeviceIoControl(
            handle.0,
            FSCTL_QUERY_USN_JOURNAL,
            None,
            0,
            Some((&raw mut data).cast()),
            size_of::<USN_JOURNAL_DATA_V0>() as u32,
            Some(&mut returned),
            None,
        )
    }
    .ok()?;
    Some(data)
}

/// The journal's current end, or `None` if the drive has no journal (FAT, exFAT, network…).
pub fn position(root: &Path) -> Option<Position> {
    let data = query(&open_root(root)?)?;
    Some(Position { journal: data.UsnJournalID, usn: data.NextUsn })
}

/// The oldest position the journal still holds.
#[cfg(test)]
pub fn oldest(root: &Path) -> Option<Position> {
    let data = query(&open_root(root)?)?;
    Some(Position { journal: data.UsnJournalID, usn: data.FirstUsn })
}

/// Folders in which something was created, deleted or renamed since `from`, and the position
/// they bring the index up to. `None` when the journal cannot cover the gap (it was recreated
/// or has already discarded those records); the drive then needs a full scan.
pub fn changed_folders(root: &Path, from: Position) -> Option<(Vec<PathBuf>, Position)> {
    let handle = open_root(root)?;
    let data = query(&handle)?;
    if data.UsnJournalID != from.journal || from.usn < data.FirstUsn || from.usn > data.NextUsn {
        return None;
    }
    let end = data.NextUsn;
    let mut parents = HashSet::new();
    let mut buffer = vec![0u8; 1 << 20];
    let mut start = from.usn;
    while start < end {
        let input = READ_USN_JOURNAL_DATA_V1 {
            StartUsn: start,
            ReasonMask: NAME_CHANGES,
            ReturnOnlyOnClose: 0,
            Timeout: 0,
            BytesToWaitFor: 0,
            UsnJournalID: data.UsnJournalID,
            MinMajorVersion: 2,
            MaxMajorVersion: 2,
        };
        let mut returned = 0u32;
        unsafe {
            DeviceIoControl(
                handle.0,
                FSCTL_READ_UNPRIVILEGED_USN_JOURNAL,
                Some((&raw const input).cast()),
                size_of::<READ_USN_JOURNAL_DATA_V1>() as u32,
                Some(buffer.as_mut_ptr().cast()),
                buffer.len() as u32,
                Some(&mut returned),
                None,
            )
        }
        .ok()?;
        let returned = (returned as usize).min(buffer.len());
        if returned < 8 {
            break;
        }
        let next = i64::from_le_bytes(buffer[..8].try_into().unwrap());
        let mut at = 8;
        while let Some(record) = Record::read(&buffer[..returned], at) {
            if record.usn >= end {
                break;
            }
            if record.reason & NAME_CHANGES != 0 {
                parents.insert(record.parent);
            }
            at += record.length;
        }
        if next <= start {
            break;
        }
        start = next;
    }

    let volume = &handle;
    let folders = parents.into_par_iter().filter_map(|id| path_of(volume, id)).collect();
    Some((folders, Position { journal: data.UsnJournalID, usn: end }))
}

/// The fields of a `USN_RECORD_V2` that matter here, read from raw bytes.
struct Record {
    length: usize,
    parent: u64,
    usn: i64,
    reason: u32,
}

impl Record {
    fn read(buffer: &[u8], at: usize) -> Option<Self> {
        let bytes = buffer.get(at..at + 60)?;
        let length = u32::from_le_bytes(bytes[0..4].try_into().ok()?) as usize;
        let major = u16::from_le_bytes(bytes[4..6].try_into().ok()?);
        if length < 60 || at + length > buffer.len() || major != 2 {
            return None;
        }
        Some(Self {
            length,
            parent: u64::from_le_bytes(bytes[16..24].try_into().ok()?),
            usn: i64::from_le_bytes(bytes[24..32].try_into().ok()?),
            reason: u32::from_le_bytes(bytes[40..44].try_into().ok()?),
        })
    }
}

/// The current path of a folder from its file id. `None` if it no longer exists or is not
/// accessible (such folders are not in the index either).
fn path_of(volume: &Handle, id: u64) -> Option<PathBuf> {
    let descriptor = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 { FileId: id as i64 },
    };
    let handle = unsafe {
        OpenFileById(
            volume.0,
            &descriptor,
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            FILE_FLAG_BACKUP_SEMANTICS,
        )
    }
    .ok()
    .map(Handle)?;
    let mut buffer = vec![0u16; 32768];
    let length = unsafe { GetFinalPathNameByHandleW(handle.0, &mut buffer, GETFINALPATHNAMEBYHANDLE_FLAGS(FILE_NAME_NORMALIZED.0 | VOLUME_NAME_DOS.0)) };
    let length = length as usize;
    if length == 0 || length >= buffer.len() {
        return None;
    }
    let path = String::from_utf16(&buffer[..length]).ok()?;
    // `\\?\C:\x` → `C:\x`; UNC and other forms are not indexed.
    let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
    (path.len() >= 2 && path.as_bytes()[1] == b':').then(|| PathBuf::from(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn finds_folders_changed_since_a_position() {
        let base = std::env::temp_dir().join(format!("fihrist-journal-{}", std::process::id()));
        fs::remove_dir_all(&base).ok();
        fs::create_dir_all(base.join("eski")).unwrap();
        // The journal reports long names; the temp folder may be given in 8.3 form (RUNNER~1).
        let base = PathBuf::from(fs::canonicalize(&base).unwrap().to_str().unwrap().trim_start_matches(r"\\?\"));
        let root = PathBuf::from(&base.to_str().unwrap()[..3]);
        let Some(start) = position(&root) else {
            eprintln!("no change journal on {}; skipped", root.display());
            return;
        };

        fs::write(base.join("eski").join("yeni dosya.txt"), b"x").unwrap();
        fs::create_dir(base.join("yeni klasör")).unwrap();

        let (folders, end) = changed_folders(&root, start).expect("journal readable");
        assert!(end.usn > start.usn);
        let wanted = |path: &Path| folders.iter().any(|folder| folder.as_os_str().eq_ignore_ascii_case(path.as_os_str()));
        assert!(wanted(&base.join("eski")), "{folders:?}");
        assert!(wanted(&base), "{folders:?}");
        fs::remove_dir_all(&base).ok();

        let gone = Position { journal: start.journal.wrapping_add(1), usn: start.usn };
        assert!(changed_folders(&root, gone).is_none());
    }
}
