use std::{mem::size_of, os::windows::ffi::OsStrExt, path::Path, ptr};
use windows::{
    Win32::{
        Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
        System::{
            Com::{
                COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx,
            },
            DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
            Ole::CF_UNICODETEXT,
        },
        UI::{
            Shell::{
                Common::ITEMIDLIST, SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
    core::PCWSTR,
};

struct ComApartment;

impl ComApartment {
    fn initialize() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct ShellItem(*mut ITEMIDLIST);

impl ShellItem {
    fn parse(path: &Path) -> windows::core::Result<Self> {
        let wide = wide_path(path);
        let mut item = ptr::null_mut();
        unsafe {
            SHParseDisplayName(PCWSTR(wide.as_ptr()), None::<&IBindCtx>, &mut item, 0, None)?;
        }
        Ok(Self(item))
    }
}

impl Drop for ShellItem {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn checked_path(path: &str) -> Result<&Path, String> {
    let target = Path::new(path);
    if path.contains(['\0', '"']) || !target.is_absolute() || !target.exists() {
        return Err("Bu dosya veya klasöre artık erişilemiyor.".into());
    }
    Ok(target)
}

pub fn open_path(path: &str, reveal: bool) -> Result<(), String> {
    let target = checked_path(path)?;
    let _com = ComApartment::initialize().map_err(|_| "Windows dosya işlemi başlatılamadı.")?;
    if reveal && target.parent().is_some() {
        let item = ShellItem::parse(target).map_err(|_| "Öğe Dosya Gezgini’nde bulunamadı.")?;
        return unsafe { SHOpenFolderAndSelectItems(item.0, None, 0) }
            .map_err(|_| "Öğe Dosya Gezgini’nde seçilemedi.".into());
    }

    let wide = wide_path(target);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("Windows bu öğeyi açamadı.".into());
    }
    Ok(())
}

struct Clipboard;

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

struct ClipboardBuffer(HGLOBAL);

impl Drop for ClipboardBuffer {
    fn drop(&mut self) {
        let _ = unsafe { GlobalFree(Some(self.0)) };
    }
}

pub fn copy_text(owner: HWND, text: &str) -> Result<(), String> {
    if text.contains('\0') {
        return Err("Metin panoya kopyalanamadı.".into());
    }
    write_clipboard(owner, text).map_err(|_| "Panoya erişilemedi. Tekrar dene.".into())
}

fn write_clipboard(owner: HWND, text: &str) -> windows::core::Result<()> {
    let utf16: Vec<u16> = text.encode_utf16().chain([0]).collect();
    unsafe {
        let buffer = ClipboardBuffer(GlobalAlloc(GMEM_MOVEABLE, utf16.len() * size_of::<u16>())?);
        let address = GlobalLock(buffer.0).cast::<u16>();
        if address.is_null() {
            return Err(windows::core::Error::from_thread());
        }
        ptr::copy_nonoverlapping(utf16.as_ptr(), address, utf16.len());
        let _ = GlobalUnlock(buffer.0);

        OpenClipboard(Some(owner))?;
        let _clipboard = Clipboard;
        EmptyClipboard()?;
        SetClipboardData(CF_UNICODETEXT.0.into(), Some(HANDLE(buffer.0.0)))?;
        // After SetClipboardData succeeds, Windows owns the buffer.
        std::mem::forget(buffer);
    }
    Ok(())
}
