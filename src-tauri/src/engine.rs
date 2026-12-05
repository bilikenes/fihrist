//! Search engine: owns the index, keeps it current with the file system watcher, refreshes it
//! with a full scan at startup and persists it so the next launch can search immediately.

use crate::index::{self, Index};
use crate::query::{Query, Scratch};
use notify::{
    Event, EventKind, RecursiveMode, Watcher,
    event::ModifyKind,
};
use rayon::prelude::*;
use serde::Serialize;
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const SAVE_EVERY: Duration = Duration::from_secs(10 * 60);
const RESCAN_EVERY: Duration = Duration::from_secs(10 * 60);
const BATCH_WINDOW: Duration = Duration::from_millis(250);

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
    Indexing,
    InvalidQuery,
    QueryFailed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// An index is loaded and searchable.
    pub ready: bool,
    /// A full scan is running (the first one, or a refresh of a loaded index).
    pub scanning: bool,
    /// Indexed items, or items found so far while the first scan runs.
    pub items: u64,
}

struct Cached {
    query: String,
    generation: u64,
    ids: Arc<Vec<u32>>,
}

enum Observation {
    Gone(PathBuf),
    Present(Vec<(PathBuf, bool)>),
}

pub struct Engine {
    index: RwLock<Option<Index>>,
    /// Bumped on every change to the index, so cached results know when they are stale.
    generation: AtomicU64,
    scanning: AtomicBool,
    progress: AtomicU64,
    /// While a scan runs, watcher changes are also queued here and replayed on the new index.
    replay: Mutex<Option<Vec<PathBuf>>>,
    cached: Mutex<Option<Cached>>,
    cache_file: PathBuf,
    roots: Vec<(String, PathBuf)>,
}

impl Engine {
    pub fn start(cache_file: PathBuf) -> Arc<Self> {
        let engine = Arc::new(Self {
            index: RwLock::new(None),
            generation: AtomicU64::new(0),
            scanning: AtomicBool::new(true),
            progress: AtomicU64::new(0),
            replay: Mutex::new(Some(Vec::new())),
            cached: Mutex::new(None),
            cache_file,
            roots: local_drives(),
        });
        let worker = Arc::clone(&engine);
        thread::spawn(move || {
            if let Ok(index) = Index::load(&worker.cache_file) {
                *worker.index.write().unwrap() = Some(index);
                worker.generation.fetch_add(1, Ordering::Relaxed);
            }
            let watcher = Arc::clone(&worker);
            thread::spawn(move || watcher.watch());
            worker.rescan();
        });
        engine
    }

    pub fn status(&self) -> EngineStatus {
        let index = self.index.read().unwrap();
        let scanning = self.scanning.load(Ordering::Relaxed);
        EngineStatus {
            ready: index.is_some(),
            scanning,
            items: match index.as_ref() {
                Some(index) => index.live() as u64,
                None => self.progress.load(Ordering::Relaxed),
            },
        }
    }

    pub fn search(&self, text: &str, offset: u32, limit: u32) -> Result<SearchPage, SearchError> {
        if text.contains('\0') || text.encode_utf16().count() > 4096 {
            return Err(SearchError::InvalidQuery);
        }
        let guard = self.index.read().map_err(|_| SearchError::QueryFailed)?;
        let index = guard.as_ref().ok_or(SearchError::Indexing)?;
        let generation = self.generation.load(Ordering::Relaxed);

        let reuse = self.cached.lock().map_err(|_| SearchError::QueryFailed)?.as_ref().and_then(
            |cached| (cached.query == text && cached.generation == generation).then(|| Arc::clone(&cached.ids)),
        );
        let ids = match reuse {
            Some(ids) => ids,
            None => {
                let ids = Arc::new(run(index, &Query::parse(text)));
                *self.cached.lock().map_err(|_| SearchError::QueryFailed)? = Some(Cached {
                    query: text.to_owned(),
                    generation,
                    ids: Arc::clone(&ids),
                });
                ids
            }
        };

        let start = (offset as usize).min(ids.len());
        let end = (start + limit.clamp(1, 100) as usize).min(ids.len());
        let items = ids[start..end]
            .iter()
            .map(|&id| SearchResult {
                name: index.name(id).to_owned(),
                path: index.path(id),
                is_folder: index.is_folder(id),
            })
            .collect();
        Ok(SearchPage { items, total: ids.len().min(u32::MAX as usize) as u32 })
    }

    /// Builds a fresh index from disk and swaps it in.
    fn rescan(&self) {
        self.scanning.store(true, Ordering::Relaxed);
        self.progress.store(0, Ordering::Relaxed);
        self.replay.lock().unwrap().get_or_insert_with(Vec::new);

        let mut fresh = index::scan(&self.roots, &self.progress);

        // Replay what changed during the scan: most of it without blocking searches, the
        // remainder while holding the lock so nothing slips through.
        let early = self.replay.lock().unwrap().replace(Vec::new()).unwrap_or_default();
        let early = observe(&fresh, early);
        apply(&mut fresh, early);
        {
            let mut live = self.index.write().unwrap();
            let late = self.replay.lock().unwrap().take().unwrap_or_default();
            let late = observe(&fresh, late);
            apply(&mut fresh, late);
            *live = Some(fresh);
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        self.scanning.store(false, Ordering::Relaxed);
        self.save();
    }

    fn save(&self) {
        if let Some(index) = self.index.read().unwrap().as_ref() {
            let _ = index.save(&self.cache_file);
        }
    }

    fn watch(self: Arc<Self>) {
        let (send, receive) = mpsc::channel::<notify::Result<Event>>();
        let Ok(mut watcher) = notify::recommended_watcher(move |event| {
            let _ = send.send(event);
        }) else {
            return;
        };
        for (_, root) in &self.roots {
            let _ = watcher.watch(root, RecursiveMode::Recursive);
        }

        let mut last_save = Instant::now();
        let mut saved_generation = self.generation.load(Ordering::Relaxed);
        let mut last_rescan = Instant::now();
        loop {
            let first = match receive.recv_timeout(SAVE_EVERY) {
                Ok(event) => event,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let generation = self.generation.load(Ordering::Relaxed);
                    if generation != saved_generation && !self.scanning.load(Ordering::Relaxed) {
                        self.save();
                        saved_generation = generation;
                        last_save = Instant::now();
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };

            let mut paths = HashSet::new();
            let mut overflowed = collect(first, &mut paths);
            let deadline = Instant::now() + BATCH_WINDOW;
            while let Some(wait) = deadline.checked_duration_since(Instant::now()) {
                match receive.recv_timeout(wait) {
                    Ok(event) => overflowed |= collect(event, &mut paths),
                    Err(_) => break,
                }
            }

            if !paths.is_empty() {
                let paths: Vec<PathBuf> = paths.into_iter().collect();
                if let Some(replay) = self.replay.lock().unwrap().as_mut() {
                    replay.extend(paths.iter().cloned());
                }
                let observed = match self.index.read().unwrap().as_ref() {
                    Some(index) => observe(index, paths),
                    None => Vec::new(),
                };
                if !observed.is_empty() {
                    let mut index = self.index.write().unwrap();
                    if let Some(index) = index.as_mut() {
                        apply(index, observed);
                        self.generation.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }

            // The watcher's buffer overflowed and changes were lost: rescan, but not too often.
            if overflowed
                && last_rescan.elapsed() > RESCAN_EVERY
                && !self.scanning.load(Ordering::Relaxed)
            {
                last_rescan = Instant::now();
                let engine = Arc::clone(&self);
                thread::spawn(move || engine.rescan());
            }

            if last_save.elapsed() > SAVE_EVERY && !self.scanning.load(Ordering::Relaxed) {
                self.save();
                saved_generation = self.generation.load(Ordering::Relaxed);
                last_save = Instant::now();
            }
        }
    }
}

/// Collects the paths whose names appeared or disappeared. Returns true if events were lost.
fn collect(event: notify::Result<Event>, paths: &mut HashSet<PathBuf>) -> bool {
    let Ok(event) = event else {
        return false;
    };
    let relevant = match event.kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any | EventKind::Other => true,
        EventKind::Modify(ModifyKind::Name(_) | ModifyKind::Any) => true,
        EventKind::Modify(_) | EventKind::Access(_) => false,
    };
    let rescan = event.need_rescan();
    if relevant {
        paths.extend(event.paths);
    }
    rescan
}

/// Checks the disk for each changed path. Runs without the write lock.
fn observe(index: &Index, paths: Vec<PathBuf>) -> Vec<Observation> {
    paths
        .into_iter()
        .filter_map(|path| match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                use std::os::windows::fs::FileTypeExt;
                let kind = metadata.file_type();
                let folder = kind.is_dir() || kind.is_symlink_dir();
                let mut found = vec![(path.clone(), folder)];
                // A folder that is new to the index (created or moved in) brings its contents.
                if folder && !kind.is_symlink() && index.lookup(&path).is_none() {
                    found.extend(index::list_tree(&path));
                }
                Some(Observation::Present(found))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Some(Observation::Gone(path)),
            Err(_) => None,
        })
        .collect()
}

fn apply(index: &mut Index, observed: Vec<Observation>) {
    let mut removed_folder = false;
    for observation in &observed {
        if let Observation::Gone(path) = observation
            && let Some(id) = index.lookup(path)
        {
            removed_folder |= index.is_folder(id);
            index.remove(id);
        }
    }
    if removed_folder {
        index.remove_orphans();
    }
    for observation in observed {
        if let Observation::Present(found) = observation {
            for (path, folder) in found {
                index.ensure(&path, folder);
            }
        }
    }
}

/// Finds every matching entry, sorted by name like Everything's default view.
fn run(index: &Index, query: &Query) -> Vec<u32> {
    let mut ids: Vec<u32> = (0..index.len() as u32)
        .into_par_iter()
        .map_init(Scratch::default, |scratch, id| {
            (index.is_live(id) && query.matches(index, id, scratch)).then_some(id)
        })
        .flatten()
        .collect();
    ids.par_sort_unstable_by(|&a, &b| {
        let (left, right) = (index.name(a), index.name(b));
        left.bytes()
            .map(|byte| byte.to_ascii_lowercase())
            .cmp(right.bytes().map(|byte| byte.to_ascii_lowercase()))
            .then(a.cmp(&b))
    });
    ids
}

/// Fixed and removable drives, e.g. `("C:", "C:\")`.
fn local_drives() -> Vec<(String, PathBuf)> {
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    use windows::core::PCWSTR;
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;

    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|bit| mask & (1 << bit) != 0)
        .filter_map(|bit| {
            let letter = (b'A' + bit) as char;
            let root = format!("{letter}:\\");
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            let kind = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
            (kind == DRIVE_FIXED || kind == DRIVE_REMOVABLE)
                .then(|| (format!("{letter}:"), Path::new(&root).to_path_buf()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watcher_changes_update_the_index() {
        let root = std::env::temp_dir().join(format!("fihrist-engine-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let mut index = Index::default();
        index.ensure(&root, true);

        // A folder with contents appears in a single event, as when it is moved in.
        fs::create_dir_all(root.join("taşındı").join("alt")).unwrap();
        fs::write(root.join("taşındı").join("alt").join("not.txt"), b"x").unwrap();
        let observed = observe(&index, vec![root.join("taşındı")]);
        apply(&mut index, observed);
        let note = root.join("taşındı").join("alt").join("not.txt");
        assert!(index.lookup(&note).is_some());
        assert_eq!(run(&index, &Query::parse("not.txt")).len(), 1);

        fs::remove_dir_all(root.join("taşındı")).unwrap();
        let observed = observe(&index, vec![root.join("taşındı")]);
        apply(&mut index, observed);
        assert!(index.lookup(&note).is_none());
        assert!(index.lookup(&root).is_some());
        assert!(run(&index, &Query::parse("not.txt")).is_empty());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn results_are_sorted_by_name() {
        let mut index = Index::default();
        for name in ["b.txt", "A.txt", "c.txt"] {
            index.ensure(&Path::new(r"Z:\").join(name), false);
        }
        let names: Vec<_> = run(&index, &Query::parse(".txt"))
            .into_iter()
            .map(|id| index.name(id).to_owned())
            .collect();
        assert_eq!(names, ["A.txt", "b.txt", "c.txt"]);
    }
}

#[cfg(test)]
mod benchmark {
    use super::*;

    /// `cargo test --release -- --ignored --nocapture benchmark`
    #[test]
    #[ignore]
    fn scan_and_search_local_drives() {
        let progress = AtomicU64::new(0);
        let started = Instant::now();
        let index = index::scan(&local_drives(), &progress);
        println!("scan: {} items in {:?}", index.live(), started.elapsed());
        for text in ["a", "rapor", "*.pdf", "ext:dll;exe", r"windows\system32 ext:dll", "!a"] {
            let started = Instant::now();
            let hits = run(&index, &Query::parse(text)).len();
            println!("{text:>28}: {hits:>9} hits in {:?}", started.elapsed());
        }
        let file = std::env::temp_dir().join("fihrist-benchmark-index.bin");
        let started = Instant::now();
        index.save(&file).unwrap();
        println!("save: {:?}, {} MB", started.elapsed(), fs::metadata(&file).unwrap().len() / 1_000_000);
        let started = Instant::now();
        let loaded = Index::load(&file).unwrap();
        println!("load: {} items in {:?}", loaded.live(), started.elapsed());
        fs::remove_file(file).ok();
    }
}
