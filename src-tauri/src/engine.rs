//! Search engine: owns the index, keeps it current and persists it.
//!
//! - First run: every drive is scanned once (about 10–30 seconds).
//! - While running: the file system watcher applies changes as they happen.
//! - Closing: the index is saved together with each drive's NTFS change journal position.
//! - Next launch: the saved index is searchable within a second, then only the folders the
//!   journal reports as changed since that position are read again. Drives without a journal
//!   (FAT, exFAT) or whose journal no longer covers the gap are scanned again on their own.

use crate::index::{self, Found, Index, Kind};
use crate::journal::{self, Position};
use crate::query::{Query, Scratch};
use notify::{Event, EventKind, RecursiveMode, Watcher, event::ModifyKind};
use rayon::prelude::*;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, RwLock,
        atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

/// Indexing work runs on its own lower-priority threads. Searches use rayon's global pool, so
/// they never queue behind a scan, and the window stays responsive while one runs.
fn background() -> &'static rayon::ThreadPool {
    static POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        let threads = thread::available_parallelism().map_or(2, |count| count.get().saturating_sub(1).max(1));
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|number| format!("fihrist-index-{number}"))
            .start_handler(|_| {
                use windows::Win32::System::Threading::{
                    GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
                };
                unsafe {
                    let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
                }
            })
            .build()
            .expect("indexing threads")
    })
}

const SAVE_EVERY: Duration = Duration::from_secs(10 * 60);
const BATCH_WINDOW: Duration = Duration::from_millis(250);
/// How often the watcher loop wakes up when nothing happens.
const TICK: Duration = Duration::from_secs(5);
/// A journal position becomes the checkpoint once the watcher has had this long to apply
/// everything before it.
const SETTLE: Duration = Duration::from_secs(5);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub name: String,
    pub path: String,
    pub is_folder: bool,
}

#[derive(Debug, Serialize)]
pub struct ExtensionCount {
    pub extension: String,
    pub count: u32,
}

/// Most extensions offered as filters for one search.
const MAX_EXTENSIONS: usize = 30;
/// Recent queries whose results are kept.
const CACHED_QUERIES: usize = 3;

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
    /// `loading`, `scanning` (first full scan), `updating` (catching up on changes) or `idle`.
    pub phase: &'static str,
    /// Indexed items, or items found so far while the first scan runs.
    pub items: u64,
}

const LOADING: u8 = 0;
const SCANNING: u8 = 1;
const UPDATING: u8 = 2;
const IDLE: u8 = 3;

struct Cached {
    query: String,
    generation: u64,
    ids: Arc<Vec<u32>>,
}

enum Observation {
    Gone(PathBuf),
    Present(Vec<Found>),
}

pub struct Engine {
    index: RwLock<Option<Index>>,
    /// Bumped on every change to the index, so cached results know when they are stale.
    generation: AtomicU64,
    /// The generation last written to disk.
    saved: AtomicU64,
    /// The journal checkpoints moved since the last save.
    checkpoints_moved: AtomicBool,
    phase: AtomicU8,
    progress: AtomicU64,
    /// While a scan or catch-up runs, watcher changes are also queued here and replayed after.
    replay: Mutex<Option<Vec<PathBuf>>>,
    cached: Mutex<Vec<Cached>>,
    cache_file: PathBuf,
    roots: Vec<(String, PathBuf)>,
}

impl Engine {
    pub fn start(cache_file: PathBuf) -> Arc<Self> {
        let engine = Arc::new(Self {
            index: RwLock::new(None),
            generation: AtomicU64::new(0),
            saved: AtomicU64::new(0),
            checkpoints_moved: AtomicBool::new(false),
            phase: AtomicU8::new(LOADING),
            progress: AtomicU64::new(0),
            replay: Mutex::new(Some(Vec::new())),
            cached: Mutex::new(Vec::new()),
            cache_file,
            roots: local_drives(),
        });
        let worker = Arc::clone(&engine);
        thread::spawn(move || background().install(|| {
            let started = Instant::now();
            let loaded = Index::load(&worker.cache_file).ok();
            let has_index = loaded.is_some();
            trace!("load: {:?} in {:?}", loaded.as_ref().map(Index::live), started.elapsed());
            if let Some(index) = loaded {
                *worker.index.write().unwrap() = Some(index);
                let generation = worker.generation.fetch_add(1, Ordering::Relaxed) + 1;
                worker.saved.store(generation, Ordering::Relaxed);
            }
            // The watcher must be listening before the journal is read, so that nothing falls
            // between the journal's end and the watcher's start.
            let (ready, listening) = mpsc::channel();
            let watcher = Arc::clone(&worker);
            thread::spawn(move || watcher.watch(ready));
            let _ = listening.recv_timeout(Duration::from_secs(10));
            let started = Instant::now();
            if has_index {
                worker.catch_up(true);
                trace!("catch-up done in {:?}", started.elapsed());
            } else {
                worker.rescan();
                trace!("full scan done in {:?}", started.elapsed());
            }
        }));
        engine
    }

    pub fn status(&self) -> EngineStatus {
        let index = self.index.read().unwrap();
        EngineStatus {
            ready: index.is_some(),
            phase: match self.phase.load(Ordering::Relaxed) {
                LOADING => "loading",
                SCANNING => "scanning",
                UPDATING => "updating",
                _ => "idle",
            },
            items: match index.as_ref() {
                Some(index) => index.live() as u64,
                None => self.progress.load(Ordering::Relaxed),
            },
        }
    }

    /// The file extensions among the matches of `text`, most common first.
    pub fn extensions(&self, text: &str) -> Result<Vec<ExtensionCount>, SearchError> {
        let guard = self.index.read().map_err(|_| SearchError::QueryFailed)?;
        let index = guard.as_ref().ok_or(SearchError::Indexing)?;
        let ids = self.matches(index, text)?;
        let mut counts: HashMap<String, u32> = HashMap::new();
        for &id in ids.iter() {
            if index.is_folder(id) {
                continue;
            }
            if let Some((stem, ext)) = index.name(id).rsplit_once('.')
                && !stem.is_empty()
                && !ext.is_empty()
                && ext.len() <= 16
            {
                *counts.entry(ext.to_lowercase()).or_default() += 1;
            }
        }
        let mut list: Vec<ExtensionCount> =
            counts.into_iter().map(|(extension, count)| ExtensionCount { extension, count }).collect();
        list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.extension.cmp(&b.extension)));
        list.truncate(MAX_EXTENSIONS);
        Ok(list)
    }

    pub fn search(&self, text: &str, offset: u32, limit: u32) -> Result<SearchPage, SearchError> {
        let guard = self.index.read().map_err(|_| SearchError::QueryFailed)?;
        let index = guard.as_ref().ok_or(SearchError::Indexing)?;
        let ids = self.matches(index, text)?;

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

    /// Matching ids in display order; the last query's result is reused until the index changes.
    fn matches(&self, index: &Index, text: &str) -> Result<Arc<Vec<u32>>, SearchError> {
        if text.contains('\0') || text.encode_utf16().count() > 4096 {
            return Err(SearchError::InvalidQuery);
        }
        let generation = self.generation.load(Ordering::Relaxed);

        let reuse = self.cached.lock().map_err(|_| SearchError::QueryFailed)?.iter().find_map(
            |cached| (cached.query == text && cached.generation == generation).then(|| Arc::clone(&cached.ids)),
        );
        Ok(match reuse {
            Some(ids) => ids,
            None => {
                let ids = Arc::new(run(index, &Query::parse(text)));
                let mut cache = self.cached.lock().map_err(|_| SearchError::QueryFailed)?;
                cache.retain(|cached| cached.generation == generation && cached.query != text);
                // Küçük bir önbellek: ad araması ile uzantı süzgeçli hali birbirini silmesin.
                if cache.len() >= CACHED_QUERIES {
                    cache.remove(0);
                }
                cache.push(Cached { query: text.to_owned(), generation, ids: Arc::clone(&ids) });
                ids
            }
        })
    }

    fn busy(&self) -> bool {
        self.phase.load(Ordering::Relaxed) != IDLE
    }

    /// Current journal positions of the drives that have one.
    fn positions(&self, drives: &[(String, PathBuf)]) -> Vec<(String, Position)> {
        drives
            .iter()
            .filter_map(|(name, root)| journal::position(root).map(|position| (name.clone(), position)))
            .collect()
    }

    /// Scans every drive and swaps the result in. Only used when there is no saved index.
    fn rescan(&self) {
        self.phase.store(SCANNING, Ordering::Relaxed);
        self.progress.store(0, Ordering::Relaxed);
        self.replay.lock().unwrap().get_or_insert_with(Vec::new);

        // Positions are taken before scanning: replaying a little too much is harmless.
        let positions = self.positions(&self.roots);
        let mut fresh = index::scan(&self.roots, &self.progress);
        fresh.checkpoints = positions;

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
        self.phase.store(IDLE, Ordering::Relaxed);
        self.save();
    }

    /// Brings a loaded index up to date from the change journals. Drives that cannot be caught
    /// up this way are scanned again on their own when `allow_scan` is set.
    fn catch_up(&self, allow_scan: bool) {
        self.phase.store(UPDATING, Ordering::Relaxed);
        self.replay.lock().unwrap().get_or_insert_with(Vec::new);

        let (indexed, checkpoints) = {
            let guard = self.index.read().unwrap();
            let Some(index) = guard.as_ref() else {
                self.phase.store(IDLE, Ordering::Relaxed);
                return;
            };
            let indexed: Vec<String> = index.roots().into_iter().map(|(_, name)| name).collect();
            (indexed, index.checkpoints.clone())
        };

        let mut folders = Vec::new();
        let mut positions = Vec::new();
        let mut to_scan = Vec::new();
        for (name, root) in &self.roots {
            let from = checkpoints.iter().find(|(drive, _)| drive == name).map(|(_, position)| *position);
            match from.filter(|_| indexed.contains(name)).and_then(|from| journal::changed_folders(root, from)) {
                Some((changed, reached)) => {
                    folders.extend(changed);
                    positions.push((name.clone(), reached));
                }
                None => to_scan.push((name.clone(), root.clone())),
            }
        }
        trace!("journal: {} changed folders; full scan needed for {:?}", folders.len(), to_scan);
        let gone: Vec<String> = indexed
            .into_iter()
            .filter(|name| !self.roots.iter().any(|(drive, _)| drive == name))
            .collect();

        sync(&self.index, &self.generation, folders);

        if allow_scan && (!to_scan.is_empty() || !gone.is_empty()) {
            positions.extend(self.positions(&to_scan));
            let fresh = (!to_scan.is_empty()).then(|| index::scan(&to_scan, &self.progress));
            let mut guard = self.index.write().unwrap();
            if let Some(index) = guard.as_mut() {
                for name in gone.iter().chain(to_scan.iter().map(|(name, _)| name)) {
                    index.remove_root(name);
                }
                if let Some(fresh) = fresh {
                    index.graft(&fresh);
                }
                self.generation.fetch_add(1, Ordering::Relaxed);
            }
        }

        // Replay watcher changes that happened meanwhile, then record how far the index is.
        let early = self.replay.lock().unwrap().replace(Vec::new()).unwrap_or_default();
        self.apply_paths(early);
        {
            let mut guard = self.index.write().unwrap();
            let late = self.replay.lock().unwrap().take().unwrap_or_default();
            if let Some(index) = guard.as_mut() {
                if !late.is_empty() {
                    let late = observe(index, late);
                    apply(index, late);
                    self.generation.fetch_add(1, Ordering::Relaxed);
                }
                merge_checkpoints(index, positions);
                self.checkpoints_moved.store(true, Ordering::Relaxed);
            }
        }
        self.phase.store(IDLE, Ordering::Relaxed);
        self.save_if_changed();
    }

    fn apply_paths(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        let observed = match self.index.read().unwrap().as_ref() {
            Some(index) => observe(index, paths),
            None => return,
        };
        if let Some(index) = self.index.write().unwrap().as_mut() {
            apply(index, observed);
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn save(&self) {
        let guard = self.index.read().unwrap();
        if let Some(index) = guard.as_ref() {
            let generation = self.generation.load(Ordering::Relaxed);
            self.checkpoints_moved.store(false, Ordering::Relaxed);
            let started = Instant::now();
            let saved = index.save(&self.cache_file).is_ok();
            trace!("save: {saved} in {:?}", started.elapsed());
            if saved {
                self.saved.store(generation, Ordering::Relaxed);
            } else {
                self.checkpoints_moved.store(true, Ordering::Relaxed);
            }
        }
    }

    /// Saves the index if it or its checkpoints changed since the last save. Also called when
    /// the app closes, so the next launch only has to catch up on what happens after.
    pub fn save_if_changed(&self) {
        if self.generation.load(Ordering::Relaxed) != self.saved.load(Ordering::Relaxed)
            || self.checkpoints_moved.load(Ordering::Relaxed)
        {
            self.save();
        }
    }

    fn watch(self: Arc<Self>, ready: mpsc::Sender<()>) {
        let (send, receive) = mpsc::channel::<notify::Result<Event>>();
        let watcher = notify::recommended_watcher(move |event| {
            let _ = send.send(event);
        });
        let Ok(mut watcher) = watcher else {
            let _ = ready.send(());
            return;
        };
        for (_, root) in &self.roots {
            let _ = watcher.watch(root, RecursiveMode::Recursive);
        }
        let _ = ready.send(());

        let mut last_save = Instant::now();
        // A journal position waiting to become the checkpoint, and when it was taken.
        let mut pending: Option<(Instant, Vec<(String, Position)>)> = None;
        let mut missed = false;
        loop {
            let mut paths = HashSet::new();
            match receive.recv_timeout(TICK) {
                Ok(first) => {
                    missed |= collect(first, &mut paths);
                    let deadline = Instant::now() + BATCH_WINDOW;
                    while let Some(wait) = deadline.checked_duration_since(Instant::now()) {
                        match receive.recv_timeout(wait) {
                            Ok(event) => missed |= collect(event, &mut paths),
                            Err(_) => break,
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }

            if !paths.is_empty() {
                let paths: Vec<PathBuf> = paths.into_iter().collect();
                if let Some(replay) = self.replay.lock().unwrap().as_mut() {
                    replay.extend(paths.iter().cloned());
                }
                self.apply_paths(paths);
            }
            if self.busy() {
                continue;
            }

            if missed {
                // The watcher's buffer overflowed: the journal says what was missed.
                missed = false;
                pending = None;
                let engine = Arc::clone(&self);
                thread::spawn(move || background().install(|| engine.catch_up(false)));
                continue;
            }

            match pending.take() {
                Some((taken, positions)) if taken.elapsed() >= SETTLE => {
                    if let Some(index) = self.index.write().unwrap().as_mut()
                        && positions.iter().any(|entry| !index.checkpoints.contains(entry))
                    {
                        merge_checkpoints(index, positions);
                        self.checkpoints_moved.store(true, Ordering::Relaxed);
                    }
                }
                Some(waiting) => pending = Some(waiting),
                None => pending = Some((Instant::now(), self.positions(&self.roots))),
            }

            if last_save.elapsed() > SAVE_EVERY {
                self.save_if_changed();
                last_save = Instant::now();
            }
        }
    }
}

fn merge_checkpoints(index: &mut Index, positions: Vec<(String, Position)>) {
    for (drive, position) in positions {
        match index.checkpoints.iter_mut().find(|(name, _)| *name == drive) {
            Some(entry) => entry.1 = position,
            None => index.checkpoints.push((drive, position)),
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
                let kind = Kind { folder: kind.is_dir() || kind.is_symlink_dir(), link: kind.is_symlink() };
                // A folder that is new to the index (created or moved in) brings its contents.
                let found = if kind.walkable() && index.lookup(&path).is_none() {
                    index::list_tree(&path, kind)
                } else {
                    vec![Found { path, kind, parent: usize::MAX }]
                };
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
        if let Observation::Present(found) = observation
            && let Some(first) = found.first()
            && let Some(root) = index.ensure(&first.path, first.kind)
        {
            index.add_tree(root, &found);
        }
    }
}

/// Reads the given folders again and applies the differences: removed entries go, new ones are
/// added, and new subfolders are read in full. Returns true if anything was read.
fn sync(shared: &RwLock<Option<Index>>, generation: &AtomicU64, folders: Vec<PathBuf>) -> bool {
    if folders.is_empty() {
        return false;
    }
    // 1. Which of these folders are indexed. Folders that are not were created after the
    //    checkpoint, and their parent's listing brings them in.
    let targets: Vec<(u32, String)> = {
        let guard = shared.read().unwrap();
        let Some(index) = guard.as_ref() else { return false };
        let mut seen = HashSet::new();
        folders
            .iter()
            .filter_map(|path| index.lookup(path))
            .filter(|&id| index.kind(id).walkable() && seen.insert(id))
            .map(|id| (id, index.path(id)))
            .collect()
    };
    if targets.is_empty() {
        return false;
    }

    // 2. Read them without holding the lock.
    let listings: Vec<(u32, String, io::Result<Vec<index::Child>>)> = targets
        .into_par_iter()
        .map(|(id, path)| {
            let children = index::list_checked(Path::new(&path));
            (id, path, children)
        })
        .collect();

    // 3. Apply the differences.
    let mut new_folders = Vec::new();
    {
        let mut guard = shared.write().unwrap();
        let Some(index) = guard.as_mut() else { return false };
        let mut removed = false;
        let mut present = Vec::new();
        for (id, path, children) in listings {
            match children {
                Ok(children) => present.push((id, path, children)),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    removed = true;
                    index.remove(id);
                }
                Err(_) => {}
            }
        }
        let parents: HashSet<u32> = present.iter().map(|(id, ..)| *id).collect();
        let mut existing: HashMap<u32, Vec<u32>> = index.children_of(&parents);
        let mut buffer = String::new();
        for (id, path, children) in present {
            if !index.is_live(id) {
                continue;
            }
            let on_disk: HashSet<String> = children
                .iter()
                .map(|child| index::fold(&child.name, &mut buffer).to_owned())
                .collect();
            for child in existing.remove(&id).unwrap_or_default() {
                if !on_disk.contains(index::fold(index.name(child), &mut buffer)) {
                    removed = true;
                    index.remove(child);
                }
            }
            for child in children {
                let before = index.find(id, &child.name).map(|old| index.kind(old));
                let child_id = index.insert(id, &child.name, child.kind);
                // New folders (or ones that used to be files or links) need their contents.
                if child.kind.walkable() && before != Some(child.kind) {
                    new_folders.push((child_id, Path::new(&path).join(&child.name)));
                }
            }
        }
        if removed {
            index.remove_orphans();
        }
        generation.fetch_add(1, Ordering::Relaxed);
    }

    // 4. Add the contents of folders that appeared.
    if !new_folders.is_empty() {
        let trees: Vec<(u32, Vec<Found>)> = new_folders
            .into_par_iter()
            .map(|(id, path)| (id, index::list_tree(&path, Kind::FOLDER)))
            .collect();
        let mut guard = shared.write().unwrap();
        if let Some(index) = guard.as_mut() {
            for (id, tree) in trees {
                if index.is_live(id) {
                    index.add_tree(id, &tree);
                }
            }
            generation.fetch_add(1, Ordering::Relaxed);
        }
    }
    true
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

    fn temp(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("fihrist-{name}-{}", std::process::id()));
        fs::remove_dir_all(&path).ok();
        fs::create_dir_all(&path).unwrap();
        path
    }

    /// An index of `root` built through real drive paths, as the app's index is.
    fn index_of(root: &Path) -> Index {
        let mut index = Index::default();
        let id = index.ensure(root, Kind::FOLDER).unwrap();
        index.add_tree(id, &index::list_tree(root, Kind::FOLDER));
        index
    }

    fn paths_below(index: &Index, root: &Path) -> Vec<String> {
        let prefix = format!("{}\\", root.display());
        let mut paths: Vec<String> = (0..index.len() as u32)
            .filter(|&id| index.is_live(id))
            .map(|id| index.path(id))
            .filter(|path| path.starts_with(&prefix))
            .collect();
        paths.sort();
        paths
    }

    #[test]
    fn watcher_changes_update_the_index() {
        let root = temp("engine");
        let mut index = index_of(&root);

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
    fn rereading_changed_folders_matches_a_fresh_scan() {
        let root = temp("sync");
        fs::create_dir_all(root.join("sabit").join("iç")).unwrap();
        fs::create_dir_all(root.join("değişen")).unwrap();
        fs::write(root.join("sabit").join("iç").join("a.txt"), b"x").unwrap();
        fs::write(root.join("değişen").join("silinecek.txt"), b"x").unwrap();
        fs::create_dir_all(root.join("gidecek").join("alt")).unwrap();
        let shared = RwLock::new(Some(index_of(&root)));

        // Changes made while the app is closed.
        fs::remove_file(root.join("değişen").join("silinecek.txt")).unwrap();
        fs::write(root.join("değişen").join("eklendi.txt"), b"x").unwrap();
        fs::create_dir_all(root.join("değişen").join("yeni klasör").join("derin")).unwrap();
        fs::write(root.join("değişen").join("yeni klasör").join("derin").join("b.txt"), b"x").unwrap();
        fs::remove_dir_all(root.join("gidecek")).unwrap();

        // What the journal would report: the folders whose entries changed, including ones
        // that no longer exist or were created after the checkpoint.
        let changed = vec![
            root.join("değişen"),
            root.clone(),
            root.join("gidecek"),
            root.join("değişen").join("yeni klasör"),
        ];
        assert!(sync(&shared, &AtomicU64::new(0), changed));
        let guard = shared.read().unwrap();
        assert_eq!(paths_below(guard.as_ref().unwrap(), &root), paths_below(&index_of(&root), &root));
        drop(guard);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn extensions_are_counted_among_matches() {
        let engine = Engine {
            index: RwLock::new(None),
            generation: AtomicU64::new(0),
            saved: AtomicU64::new(0),
            checkpoints_moved: AtomicBool::new(false),
            phase: AtomicU8::new(IDLE),
            progress: AtomicU64::new(0),
            replay: Mutex::new(None),
            cached: Mutex::new(Vec::new()),
            cache_file: PathBuf::new(),
            roots: Vec::new(),
        };
        let mut index = Index::default();
        for (path, kind) in [
            (r"Z:\a.pdf", Kind::FILE),
            (r"Z:\ab.PDF", Kind::FILE),
            (r"Z:\k\a.docx", Kind::FILE),
            (r"Z:\a.d", Kind::FOLDER),
            (r"Z:\a", Kind::FILE),
            (r"Z:\b.txt", Kind::FILE),
        ] {
            index.ensure(Path::new(path), kind);
        }
        *engine.index.write().unwrap() = Some(index);
        let list = engine.extensions("a").unwrap();
        let pairs: Vec<_> = list.iter().map(|e| (e.extension.as_str(), e.count)).collect();
        assert_eq!(pairs, [("pdf", 2), ("docx", 1)]);
        assert_eq!(engine.search("a ext:docx", 0, 10).unwrap().total, 1);
        assert_eq!(engine.search("a", 0, 10).unwrap().total, 5);
    }

    #[test]
    fn results_are_sorted_by_name() {
        let mut index = Index::default();
        for name in ["b.txt", "A.txt", "c.txt"] {
            index.ensure(&Path::new(r"Z:\").join(name), Kind::FILE);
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
        let drives = local_drives();
        let progress = AtomicU64::new(0);
        let started = Instant::now();
        let positions: Vec<_> = drives
            .iter()
            .filter_map(|(name, root)| journal::position(root).map(|position| (name.clone(), root.clone(), position)))
            .collect();
        let mut index = index::scan(&drives, &progress);
        println!("scan: {} items in {:?}", index.live(), started.elapsed());
        for text in ["a", "rapor", "*.pdf", "ext:dll;exe", r"windows\system32 ext:dll", "!a"] {
            let started = Instant::now();
            let hits = run(&index, &Query::parse(text)).len();
            println!("{text:>28}: {hits:>9} hits in {:?}", started.elapsed());
        }
        index.checkpoints = positions.iter().map(|(name, _, position)| (name.clone(), *position)).collect();
        let file = std::env::temp_dir().join("fihrist-benchmark-index.bin");
        let started = Instant::now();
        index.save(&file).unwrap();
        println!("save: {:?}, {} MB", started.elapsed(), fs::metadata(&file).unwrap().len() / 1_000_000);
        let started = Instant::now();
        let loaded = Index::load(&file).unwrap();
        println!("load: {} items in {:?}", loaded.live(), started.elapsed());

        // Searches while a scan runs in the background, as during a first launch.
        let scanning = AtomicBool::new(true);
        thread::scope(|threads| {
            threads.spawn(|| {
                background().install(|| index::scan(&drives, &AtomicU64::new(0)));
                scanning.store(false, Ordering::Relaxed);
            });
            let small = Index::load(&file).unwrap();
            let mut slowest = Duration::ZERO;
            let mut count = 0;
            while scanning.load(Ordering::Relaxed) {
                let started = Instant::now();
                run(&small, &Query::parse("rapor"));
                slowest = slowest.max(started.elapsed());
                count += 1;
                thread::sleep(Duration::from_millis(200));
            }
            println!("during scan: {count} searches, slowest {slowest:?}");
        });

        // What a launch does: catch up on everything that changed since the scan began.
        let shared = RwLock::new(Some(loaded));
        let started = Instant::now();
        let mut folders = Vec::new();
        for (name, root, position) in &positions {
            let (changed, _) = journal::changed_folders(root, *position).expect("journal");
            println!("journal {name}: {} changed folders", changed.len());
            folders.extend(changed);
        }
        let read = started.elapsed();
        sync(&shared, &AtomicU64::new(0), folders);
        println!("catch-up: journal {read:?}, total {:?}", started.elapsed());
        fs::remove_file(&file).ok();

        // Worst case: the whole journal, as after a long time closed.
        for (name, root, _) in &positions {
            let started = Instant::now();
            let oldest = journal::oldest(root).unwrap();
            match journal::changed_folders(root, oldest) {
                Some((changed, _)) => println!("whole journal {name}: {} folders in {:?}", changed.len(), started.elapsed()),
                None => println!("whole journal {name}: not readable from 0"),
            }
        }
    }
}
