use libloading::Library;
use serde::Serialize;
use std::{path::Path, sync::Mutex};

type SetSearch = unsafe extern "system" fn(*const u16);
type SetNumber = unsafe extern "system" fn(u32);
type GetNumber = unsafe extern "system" fn() -> u32;
type Query = unsafe extern "system" fn(i32) -> i32;
type ReadPath = unsafe extern "system" fn(u32, *mut u16, u32) -> u32;

#[cfg(target_arch = "x86_64")]
pub const DLL_NAME: &str = "Everything64.dll";
#[cfg(target_arch = "aarch64")]
pub const DLL_NAME: &str = "EverythingARM64.dll";
#[cfg(target_arch = "x86")]
pub const DLL_NAME: &str = "Everything32.dll";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub name: String,
    pub path: String,
    pub is_folder: bool,
}

#[derive(Debug, Serialize)]
pub struct SearchPage {
    pub items: Vec<SearchResult>,
    pub total: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchError {
    SdkUnavailable,
    EngineUnavailable,
    InvalidQuery,
    QueryFailed,
}

pub struct Everything {
    sdk: Mutex<Result<Sdk, SearchError>>,
}

impl Everything {
    pub fn new(dll: &Path) -> Self {
        Self {
            sdk: Mutex::new(Sdk::load(dll)),
        }
    }

    pub fn ready(&self) -> Result<(), SearchError> {
        let sdk = self.sdk.lock().map_err(|_| SearchError::QueryFailed)?;
        sdk.as_ref()
            .map_err(|_| SearchError::SdkUnavailable)?
            .ready()
    }

    pub fn search(&self, query: &str, offset: u32, limit: u32) -> Result<SearchPage, SearchError> {
        let text = search_text(query)?;
        let sdk = self.sdk.lock().map_err(|_| SearchError::QueryFailed)?;
        sdk.as_ref()
            .map_err(|_| SearchError::SdkUnavailable)?
            .search(&text, offset, limit.clamp(1, 100))
    }
}

fn search_text(text: &str) -> Result<Vec<u16>, SearchError> {
    let mut wide = Vec::new();
    for unit in text.encode_utf16() {
        if unit == 0 || wide.len() == 4096 {
            return Err(SearchError::InvalidQuery);
        }
        wide.push(unit);
    }
    wide.push(0);
    Ok(wide)
}

struct Sdk {
    set_search: SetSearch,
    set_offset: SetNumber,
    set_max: SetNumber,
    major_version: GetNumber,
    query: Query,
    total: GetNumber,
    count: GetNumber,
    last_error: GetNumber,
    read_path: ReadPath,
    is_folder: unsafe extern "system" fn(u32) -> i32,
    reset: unsafe extern "system" fn(),
    _library: Library,
}

impl Sdk {
    fn load(path: &Path) -> Result<Self, SearchError> {
        // The absolute path points to the DLL included with this application.
        unsafe {
            let library = Library::new(path).map_err(|_| SearchError::SdkUnavailable)?;
            Ok(Self {
                set_search: symbol(&library, b"Everything_SetSearchW\0")?,
                set_offset: symbol(&library, b"Everything_SetOffset\0")?,
                set_max: symbol(&library, b"Everything_SetMax\0")?,
                major_version: symbol(&library, b"Everything_GetMajorVersion\0")?,
                query: symbol(&library, b"Everything_QueryW\0")?,
                total: symbol(&library, b"Everything_GetTotResults\0")?,
                count: symbol(&library, b"Everything_GetNumResults\0")?,
                last_error: symbol(&library, b"Everything_GetLastError\0")?,
                read_path: symbol(&library, b"Everything_GetResultFullPathNameW\0")?,
                is_folder: symbol(&library, b"Everything_IsFolderResult\0")?,
                reset: symbol(&library, b"Everything_Reset\0")?,
                _library: library,
            })
        }
    }

    fn ready(&self) -> Result<(), SearchError> {
        if unsafe { (self.major_version)() } == 0 {
            return Err(SearchError::EngineUnavailable);
        }
        Ok(())
    }

    fn search(&self, text: &[u16], offset: u32, limit: u32) -> Result<SearchPage, SearchError> {
        // The caller holds the SDK lock until all results have been copied.
        unsafe {
            (self.set_search)(text.as_ptr());
            (self.set_offset)(offset);
            (self.set_max)(limit);
            if (self.query)(1) == 0 {
                let error = (self.last_error)();
                (self.reset)();
                return Err(if error == 2 {
                    SearchError::EngineUnavailable
                } else {
                    SearchError::QueryFailed
                });
            }

            let total = (self.total)();
            let count = (self.count)().min(limit);
            let mut items = Vec::with_capacity(count as usize);
            let mut buffer = vec![0u16; 32768];
            for index in 0..count {
                let length =
                    (self.read_path)(index, buffer.as_mut_ptr(), buffer.len() as u32) as usize;
                if length == 0 || length >= buffer.len() {
                    (self.reset)();
                    return Err(SearchError::QueryFailed);
                }
                let path = String::from_utf16_lossy(&buffer[..length]);
                let name = Path::new(&path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(&path)
                    .to_owned();
                items.push(SearchResult {
                    name,
                    path,
                    is_folder: (self.is_folder)(index) != 0,
                });
            }
            (self.reset)();
            Ok(SearchPage { items, total })
        }
    }
}

unsafe fn symbol<T: Copy>(library: &Library, name: &[u8]) -> Result<T, SearchError> {
    unsafe { library.get::<T>(name) }
        .map(|symbol| *symbol)
        .map_err(|_| SearchError::SdkUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_unicode_and_everything_syntax() {
        let query = "ext:pdf \"görüşme 📁\"";
        let wide = search_text(query).unwrap();
        assert_eq!(wide.last(), Some(&0));
        assert_eq!(String::from_utf16(&wide[..wide.len() - 1]).unwrap(), query);
    }

    #[test]
    fn rejects_embedded_terminators_and_oversized_queries() {
        assert!(matches!(
            search_text("a\0b"),
            Err(SearchError::InvalidQuery)
        ));
        assert!(search_text(&"a".repeat(4096)).is_ok());
        assert!(matches!(
            search_text(&"a".repeat(4097)),
            Err(SearchError::InvalidQuery)
        ));
    }

    #[test]
    fn loads_official_sdk_exports() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(DLL_NAME);
        assert!(Sdk::load(&path).is_ok());
    }
}
