//! In-memory file name index.
//!
//! Every file and folder is one compact [`Entry`] that points at its parent, so full paths are
//! rebuilt on demand instead of being stored. Names live in one shared string arena. A hash of
//! `(parent, case-folded name)` gives O(1) lookups for the file system watcher.
//!
//! The saved index also stores, per drive, how far into the NTFS change journal it is current
//! (see [`crate::journal`]), so the next launch only reads folders that changed since.

use crate::journal::Position;
use rayon::prelude::*;
use std::{
    collections::{HashMap, HashSet, hash_map::DefaultHasher},
    fs,
    hash::{BuildHasherDefault, Hash, Hasher},
    io::{self, BufWriter, Write},
    os::windows::fs::FileTypeExt,
    path::{Component, Path, PathBuf, Prefix},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

pub const NONE: u32 = u32::MAX;
const FOLDER: u8 = 1;
const DELETED: u8 = 2;
const LINK: u8 = 4;
const MAGIC: &[u8; 4] = b"FHIX";
const FORMAT: u32 = 3;

#[derive(Clone, Copy)]
struct Entry {
    name_off: u32,
    parent: u32,
    name_len: u16,
    flags: u8,
}

/// What an entry is on disk.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Kind {
    pub folder: bool,
    /// Symbolic links and junctions are indexed but never followed, which avoids cycles.
    pub link: bool,
}

impl Kind {
    #[allow(dead_code)]
    pub const FILE: Self = Self { folder: false, link: false };
    pub const FOLDER: Self = Self { folder: true, link: false };

    /// A real folder whose contents are indexed.
    pub fn walkable(self) -> bool {
        self.folder && !self.link
    }

    fn flags(self) -> u8 {
        (if self.folder { FOLDER } else { 0 }) | (if self.link { LINK } else { 0 })
    }
}

/// The keys are already hashes, so the map does not hash them again.
#[derive(Default)]
struct KeyHasher(u64);

impl Hasher for KeyHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.0 = self.0.rotate_left(8) ^ u64::from(*byte);
        }
    }
    fn write_u64(&mut self, value: u64) {
        self.0 = value;
    }
}

#[derive(Default)]
pub struct Index {
    entries: Vec<Entry>,
    names: String,
    keys: HashMap<u64, u32, BuildHasherDefault<KeyHasher>>,
    live: usize,
    /// Per drive (`C:`), the change journal position the index is current up to.
    pub checkpoints: Vec<(String, Position)>,
}

/// Lowercases `text` for case-insensitive matching, borrowing it when nothing changes.
pub fn fold<'a>(text: &'a str, buffer: &'a mut String) -> &'a str {
    if text.is_ascii() {
        if !text.bytes().any(|byte| byte.is_ascii_uppercase()) {
            return text;
        }
        buffer.clear();
        buffer.extend(text.chars().map(|c| c.to_ascii_lowercase()));
    } else {
        buffer.clear();
        for c in text.chars() {
            buffer.extend(c.to_lowercase());
        }
    }
    buffer
}

pub fn key(parent: u32, name: &str) -> u64 {
    let mut buffer = String::new();
    let mut hasher = DefaultHasher::new();
    parent.hash(&mut hasher);
    fold(name, &mut buffer).hash(&mut hasher);
    hasher.finish()
}

fn same_name(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b) || fold(a, &mut String::new()) == fold(b, &mut String::new())
}

impl Index {
    /// Number of slots, including deleted ones. Valid ids are `0..len()`.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Number of files and folders currently indexed.
    pub fn live(&self) -> usize {
        self.live
    }

    pub fn is_live(&self, id: u32) -> bool {
        self.entries[id as usize].flags & DELETED == 0
    }

    pub fn is_folder(&self, id: u32) -> bool {
        self.entries[id as usize].flags & FOLDER != 0
    }

    pub fn kind(&self, id: u32) -> Kind {
        let flags = self.entries[id as usize].flags;
        Kind { folder: flags & FOLDER != 0, link: flags & LINK != 0 }
    }

    pub fn parent(&self, id: u32) -> u32 {
        self.entries[id as usize].parent
    }

    pub fn name(&self, id: u32) -> &str {
        let entry = self.entries[id as usize];
        let start = entry.name_off as usize;
        &self.names[start..start + entry.name_len as usize]
    }

    /// Writes the full path of `id` into `out`, e.g. `C:\Users\x.txt`.
    pub fn write_path(&self, id: u32, out: &mut String) {
        let mut chain = Vec::with_capacity(16);
        let mut current = id;
        while current != NONE {
            chain.push(current);
            current = self.entries[current as usize].parent;
        }
        out.clear();
        for (position, part) in chain.iter().rev().enumerate() {
            if position > 0 && !out.ends_with('\\') {
                out.push('\\');
            }
            out.push_str(self.name(*part));
        }
        if chain.len() == 1 && out.ends_with(':') {
            out.push('\\');
        }
    }

    pub fn path(&self, id: u32) -> String {
        let mut out = String::new();
        self.write_path(id, &mut out);
        out
    }

    pub fn find(&self, parent: u32, name: &str) -> Option<u32> {
        self.find_keyed(parent, name, key(parent, name))
    }

    fn find_keyed(&self, parent: u32, name: &str, name_key: u64) -> Option<u32> {
        let id = *self.keys.get(&name_key)?;
        let entry = self.entries[id as usize];
        (entry.flags & DELETED == 0 && entry.parent == parent && same_name(self.name(id), name))
            .then_some(id)
    }

    /// Adds a child, or returns the existing one with the same name.
    pub fn insert(&mut self, parent: u32, name: &str, kind: Kind) -> u32 {
        self.insert_keyed(parent, name, kind, key(parent, name))
    }

    /// Like [`Index::insert`] with a key from [`key`], so callers can hash outside a lock.
    pub fn insert_keyed(&mut self, parent: u32, name: &str, kind: Kind, name_key: u64) -> u32 {
        if let Some(id) = self.find_keyed(parent, name, name_key) {
            self.entries[id as usize].flags = kind.flags();
            return id;
        }
        let id = self.entries.len() as u32;
        self.entries.push(Entry {
            name_off: self.names.len() as u32,
            parent,
            name_len: name.len() as u16,
            flags: kind.flags(),
        });
        self.names.push_str(name);
        self.keys.insert(name_key, id);
        self.live += 1;
        id
    }

    pub fn remove(&mut self, id: u32) {
        if !self.is_live(id) {
            return;
        }
        let entry = self.entries[id as usize];
        let entry_key = key(entry.parent, self.name(id));
        if self.keys.get(&entry_key) == Some(&id) {
            self.keys.remove(&entry_key);
        }
        self.entries[id as usize].flags |= DELETED;
        self.live -= 1;
    }

    /// Removes everything below a removed folder. Parents always have smaller ids than their
    /// children, so a single forward pass reaches whole subtrees.
    pub fn remove_orphans(&mut self) {
        for id in 0..self.entries.len() as u32 {
            let parent = self.entries[id as usize].parent;
            if self.is_live(id) && parent != NONE && !self.is_live(parent) {
                self.remove(id);
            }
        }
    }

    /// The live children of each folder in `parents`, found in one pass.
    pub fn children_of(&self, parents: &HashSet<u32>) -> HashMap<u32, Vec<u32>> {
        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
        for (id, entry) in self.entries.iter().enumerate() {
            if entry.flags & DELETED == 0 && parents.contains(&entry.parent) {
                children.entry(entry.parent).or_default().push(id as u32);
            }
        }
        children
    }

    /// The indexed drives, e.g. `(id, "C:")`.
    pub fn roots(&self) -> Vec<(u32, String)> {
        (0..self.entries.len() as u32)
            .filter(|&id| self.is_live(id) && self.parent(id) == NONE)
            .map(|id| (id, self.name(id).to_owned()))
            .collect()
    }

    /// Removes a drive and everything on it.
    pub fn remove_root(&mut self, name: &str) {
        if let Some(id) = self.find(NONE, name) {
            self.remove(id);
            self.remove_orphans();
        }
        self.checkpoints.retain(|(drive, _)| drive != name);
    }

    /// Copies every entry of `other` into this index, e.g. a freshly scanned drive.
    pub fn graft(&mut self, other: &Index) {
        let mut ids = vec![NONE; other.entries.len()];
        for id in 0..other.entries.len() as u32 {
            if !other.is_live(id) {
                continue;
            }
            let parent = match other.parent(id) {
                NONE => NONE,
                parent => ids[parent as usize],
            };
            if parent == NONE && other.parent(id) != NONE {
                continue;
            }
            ids[id as usize] = self.insert(parent, other.name(id), other.kind(id));
        }
    }

    pub fn lookup(&self, path: &Path) -> Option<u32> {
        let mut parent = NONE;
        for name in split(path)? {
            parent = self.find(parent, &name)?;
        }
        (parent != NONE).then_some(parent)
    }

    /// Makes sure `path` and all its ancestors are indexed.
    pub fn ensure(&mut self, path: &Path, kind: Kind) -> Option<u32> {
        let names = split(path)?;
        let last = names.len().checked_sub(1)?;
        let mut parent = NONE;
        for (position, name) in names.iter().enumerate() {
            parent = if position == last {
                self.insert(parent, name, kind)
            } else {
                match self.find(parent, name) {
                    Some(id) => id,
                    None => self.insert(parent, name, Kind::FOLDER),
                }
            };
        }
        Some(parent)
    }

    pub fn save(&self, file: &Path) -> io::Result<()> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        let temporary = file.with_extension("tmp");
        let mut out = BufWriter::with_capacity(1 << 20, fs::File::create(&temporary)?);
        out.write_all(MAGIC)?;
        out.write_all(&FORMAT.to_le_bytes())?;
        out.write_all(&[self.checkpoints.len() as u8])?;
        for (drive, position) in &self.checkpoints {
            out.write_all(&[drive.len() as u8])?;
            out.write_all(drive.as_bytes())?;
            out.write_all(&position.journal.to_le_bytes())?;
            out.write_all(&position.usn.to_le_bytes())?;
        }
        out.write_all(&(self.live as u32).to_le_bytes())?;
        let mut remap = vec![NONE; self.entries.len()];
        let mut next = 0u32;
        for (id, entry) in self.entries.iter().enumerate() {
            if entry.flags & DELETED != 0 {
                continue;
            }
            let parent = if entry.parent == NONE { NONE } else { remap[entry.parent as usize] };
            let flags = entry.flags & (FOLDER | LINK);
            out.write_all(&parent.to_le_bytes())?;
            out.write_all(&[flags])?;
            out.write_all(&entry.name_len.to_le_bytes())?;
            out.write_all(self.name(id as u32).as_bytes())?;
            remap[id] = next;
            next += 1;
        }
        out.into_inner().map_err(|error| error.into_error())?.sync_all()?;
        fs::rename(temporary, file)
    }

    /// Loads a file written by [`Index::save`]. Its ids are already compact and ordered, so the
    /// entries are copied as they are and only the lookup keys are rebuilt, in parallel.
    pub fn load(file: &Path) -> io::Result<Self> {
        let data = fs::read(file)?;
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid index file");
        let mut reader = Reader { data: &data, at: 0 };
        if reader.take(4).ok_or_else(invalid)? != MAGIC || reader.u32().ok_or_else(invalid)? != FORMAT {
            return Err(invalid());
        }
        let mut checkpoints = Vec::new();
        for _ in 0..reader.take(1).ok_or_else(invalid)?[0] {
            let length = reader.take(1).ok_or_else(invalid)?[0] as usize;
            let drive = std::str::from_utf8(reader.take(length).ok_or_else(invalid)?).map_err(|_| invalid())?;
            let journal = u64::from_le_bytes(reader.take(8).ok_or_else(invalid)?.try_into().unwrap());
            let usn = i64::from_le_bytes(reader.take(8).ok_or_else(invalid)?.try_into().unwrap());
            checkpoints.push((drive.to_owned(), Position { journal, usn }));
        }
        let count = reader.u32().ok_or_else(invalid)? as usize;
        let mut index = Self {
            checkpoints,
            entries: Vec::with_capacity(count),
            names: String::with_capacity(data.len().saturating_sub(count * 7)),
            ..Self::default()
        };
        for id in 0..count {
            let parent = reader.u32().ok_or_else(invalid)?;
            let flags = reader.take(1).ok_or_else(invalid)?[0] & (FOLDER | LINK);
            let length = u16::from_le_bytes(reader.take(2).ok_or_else(invalid)?.try_into().unwrap());
            let name = std::str::from_utf8(reader.take(length as usize).ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
            if parent != NONE && parent as usize >= id {
                return Err(invalid());
            }
            index.entries.push(Entry {
                name_off: index.names.len() as u32,
                parent,
                name_len: length,
                flags,
            });
            index.names.push_str(name);
        }
        let keys: Vec<u64> = (0..count as u32)
            .into_par_iter()
            .map(|id| key(index.parent(id), index.name(id)))
            .collect();
        index.keys.reserve(count);
        for (id, name_key) in keys.into_iter().enumerate() {
            index.keys.insert(name_key, id as u32);
        }
        index.live = count;
        Ok(index)
    }
}

struct Reader<'a> {
    data: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let slice = self.data.get(self.at..self.at.checked_add(count)?)?;
        self.at += count;
        Some(slice)
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
}

/// `C:\Users\a` → `["C:", "Users", "a"]`. Only local drive paths are supported.
pub fn split(path: &Path) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                    names.push(format!("{}:", letter.to_ascii_uppercase() as char))
                }
                _ => return None,
            },
            Component::RootDir | Component::CurDir => {}
            Component::ParentDir => return None,
            Component::Normal(name) => names.push(name.to_str()?.to_owned()),
        }
    }
    (!names.is_empty()).then_some(names)
}

pub struct Child {
    pub name: String,
    pub kind: Kind,
}

pub fn list(folder: &Path) -> Vec<Child> {
    list_checked(folder).unwrap_or_default()
}

/// Like [`list`], but tells a missing folder apart from one that could not be read.
pub fn list_checked(folder: &Path) -> io::Result<Vec<Child>> {
    Ok(fs::read_dir(folder)?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let kind = entry.file_type().ok()?;
            Some(Child {
                name: entry.file_name().into_string().ok()?,
                kind: Kind { folder: kind.is_dir() || kind.is_symlink_dir(), link: kind.is_symlink() },
            })
        })
        .collect())
}

/// An entry found on disk.
pub struct Found {
    pub path: PathBuf,
    pub kind: Kind,
    /// Position of the parent in the same list; `usize::MAX` for the first entry.
    pub parent: usize,
}

/// Lists `root` itself and everything below it, parents before children.
pub fn list_tree(root: &Path, kind: Kind) -> Vec<Found> {
    let mut found = vec![Found { path: root.to_path_buf(), kind, parent: usize::MAX }];
    let mut next = 0;
    while next < found.len() {
        if found[next].kind.walkable() {
            let folder = found[next].path.clone();
            for child in list(&folder) {
                let path = folder.join(&child.name);
                found.push(Found { path, kind: child.kind, parent: next });
            }
        }
        next += 1;
    }
    found
}

impl Index {
    /// Adds a tree from [`list_tree`] whose first entry is the existing entry `root`.
    pub fn add_tree(&mut self, root: u32, tree: &[Found]) {
        let mut ids = Vec::with_capacity(tree.len());
        for (position, item) in tree.iter().enumerate() {
            let id = if position == 0 {
                root
            } else {
                let Some(name) = item.path.file_name().and_then(|name| name.to_str()) else {
                    ids.push(NONE);
                    continue;
                };
                match ids.get(item.parent) {
                    Some(&parent) if parent != NONE => self.insert(parent, name, item.kind),
                    _ => NONE,
                }
            };
            ids.push(id);
        }
    }
}

/// Walks every root in parallel. `roots` holds `(name, path)` pairs such as `("C:", "C:\")`.
pub fn scan(roots: &[(String, PathBuf)], progress: &AtomicU64) -> Index {
    let index = Mutex::new(Index::default());
    rayon::scope(|scope| {
        for (name, path) in roots {
            let id = index.lock().unwrap().insert(NONE, name, Kind::FOLDER);
            let index = &index;
            scope.spawn(move |scope| walk(scope, path.clone(), id, index, progress));
        }
    });
    index.into_inner().unwrap()
}

fn walk<'s>(
    scope: &rayon::Scope<'s>,
    folder: PathBuf,
    id: u32,
    index: &'s Mutex<Index>,
    progress: &'s AtomicU64,
) {
    let children = list(&folder);
    if children.is_empty() {
        return;
    }
    let keys: Vec<u64> = children.iter().map(|child| key(id, &child.name)).collect();
    let ids: Vec<u32> = {
        let mut index = index.lock().unwrap();
        children
            .iter()
            .zip(&keys)
            .map(|(child, name_key)| index.insert_keyed(id, &child.name, child.kind, *name_key))
            .collect()
    };
    progress.fetch_add(children.len() as u64, Ordering::Relaxed);
    for (child, child_id) in children.into_iter().zip(ids) {
        if child.kind.walkable() {
            let path = folder.join(&child.name);
            scope.spawn(move |scope| walk(scope, path, child_id, index, progress));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Index {
        let mut index = Index::default();
        index.ensure(Path::new(r"Z:\Projeler\Rapor.PDF"), Kind::FILE);
        index.ensure(Path::new(r"Z:\Projeler\görüşme notları.txt"), Kind::FILE);
        index.ensure(Path::new(r"Z:\Belgeler"), Kind::FOLDER);
        index
    }

    fn temp(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("fihrist-{name}-{}", std::process::id()));
        fs::remove_dir_all(&path).ok();
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn builds_paths_and_finds_case_insensitively() {
        let index = sample();
        let id = index.lookup(Path::new(r"z:\projeler\rapor.pdf")).unwrap();
        assert_eq!(index.path(id), r"Z:\Projeler\Rapor.PDF");
        assert_eq!(index.path(index.lookup(Path::new(r"Z:\")).unwrap()), r"Z:\");
        assert!(index.lookup(Path::new(r"\\?\Z:\PROJELER\GÖRÜŞME Notları.TXT")).is_some());
        assert_eq!(index.live(), 5);
        assert_eq!(index.roots(), [(0, "Z:".to_owned())]);
    }

    #[test]
    fn removing_a_folder_removes_its_subtree() {
        let mut index = sample();
        let folder = index.lookup(Path::new(r"Z:\Projeler")).unwrap();
        index.remove(folder);
        index.remove_orphans();
        assert_eq!(index.live(), 2);
        assert!(index.lookup(Path::new(r"Z:\Projeler\Rapor.PDF")).is_none());
        index.ensure(Path::new(r"Z:\Projeler\Yeni.txt"), Kind::FILE);
        assert!(index.lookup(Path::new(r"Z:\Projeler\Yeni.txt")).is_some());
        assert_eq!(index.live(), 4);
    }

    #[test]
    fn insert_is_idempotent() {
        let mut index = sample();
        let before = index.len();
        index.ensure(Path::new(r"Z:\PROJELER\rapor.pdf"), Kind::FILE);
        assert_eq!(index.len(), before);
    }

    #[test]
    fn saves_and_loads_with_checkpoints() {
        let mut index = sample();
        index.ensure(Path::new(r"Z:\Bağlantı"), Kind { folder: true, link: true });
        index.remove(index.lookup(Path::new(r"Z:\Projeler\Rapor.PDF")).unwrap());
        index.checkpoints.push(("Z:".to_owned(), Position { journal: 7, usn: 1234 }));
        let file = temp("save").join("index.bin");
        index.save(&file).unwrap();
        let loaded = Index::load(&file).unwrap();
        fs::remove_dir_all(file.parent().unwrap()).ok();
        assert_eq!(loaded.live(), 5);
        let id = loaded.lookup(Path::new(r"Z:\Projeler\görüşme notları.txt")).unwrap();
        assert_eq!(loaded.path(id), r"Z:\Projeler\görüşme notları.txt");
        assert!(loaded.lookup(Path::new(r"Z:\Projeler\Rapor.PDF")).is_none());
        let link = loaded.lookup(Path::new(r"Z:\Bağlantı")).unwrap();
        assert_eq!(loaded.kind(link), Kind { folder: true, link: true });
        assert_eq!(loaded.checkpoints, [("Z:".to_owned(), Position { journal: 7, usn: 1234 })]);
    }

    #[test]
    fn replaces_a_drive() {
        let mut index = sample();
        index.ensure(Path::new(r"Y:\başka.txt"), Kind::FILE);
        let mut fresh = Index::default();
        fresh.ensure(Path::new(r"Z:\Yeni\dosya.txt"), Kind::FILE);
        index.remove_root("Z:");
        index.graft(&fresh);
        assert!(index.lookup(Path::new(r"Z:\Projeler")).is_none());
        assert!(index.lookup(Path::new(r"Z:\Yeni\dosya.txt")).is_some());
        assert!(index.lookup(Path::new(r"Y:\başka.txt")).is_some());
        assert_eq!(index.live(), 5);
    }

    #[test]
    fn scans_a_real_folder() {
        let root = temp("scan");
        fs::create_dir_all(root.join("a").join("b")).unwrap();
        fs::write(root.join("a").join("b").join("dosya.txt"), b"x").unwrap();
        let roots = [(root.to_str().unwrap().to_owned(), root.clone())];
        let index = scan(&roots, &AtomicU64::new(0));
        assert_eq!(index.live(), 4);
        let file = (0..index.len() as u32).find(|id| index.name(*id) == "dosya.txt").unwrap();
        assert_eq!(index.path(file), root.join("a").join("b").join("dosya.txt").to_str().unwrap());
        assert!(matches!(list_checked(&root.join("yok")), Err(error) if error.kind() == io::ErrorKind::NotFound));
        fs::remove_dir_all(&root).ok();
    }
}
