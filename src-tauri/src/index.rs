//! In-memory file name index.
//!
//! Every file and folder is one compact [`Entry`] that points at its parent, so full paths are
//! rebuilt on demand instead of being stored. Names live in one shared string arena. A hash of
//! `(parent, case-folded name)` gives O(1) lookups for the file system watcher.

use std::{
    collections::{HashMap, hash_map::DefaultHasher},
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
const MAGIC: &[u8; 4] = b"FHIX";
const FORMAT: u32 = 1;

#[derive(Clone, Copy)]
struct Entry {
    name_off: u32,
    parent: u32,
    name_len: u16,
    flags: u8,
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
    pub fn insert(&mut self, parent: u32, name: &str, folder: bool) -> u32 {
        self.insert_keyed(parent, name, folder, key(parent, name))
    }

    /// Like [`Index::insert`] with a key from [`key`], so callers can hash outside a lock.
    pub fn insert_keyed(&mut self, parent: u32, name: &str, folder: bool, name_key: u64) -> u32 {
        if let Some(id) = self.find_keyed(parent, name, name_key) {
            let entry = &mut self.entries[id as usize];
            entry.flags = if folder { FOLDER } else { 0 };
            return id;
        }
        let id = self.entries.len() as u32;
        self.entries.push(Entry {
            name_off: self.names.len() as u32,
            parent,
            name_len: name.len() as u16,
            flags: if folder { FOLDER } else { 0 },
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

    pub fn lookup(&self, path: &Path) -> Option<u32> {
        let mut parent = NONE;
        for name in split(path)? {
            parent = self.find(parent, &name)?;
        }
        (parent != NONE).then_some(parent)
    }

    /// Makes sure `path` and all its ancestors are indexed.
    pub fn ensure(&mut self, path: &Path, folder: bool) -> Option<u32> {
        let names = split(path)?;
        let last = names.len().checked_sub(1)?;
        let mut parent = NONE;
        for (position, name) in names.iter().enumerate() {
            parent = if position == last {
                self.insert(parent, name, folder)
            } else {
                match self.find(parent, name) {
                    Some(id) => id,
                    None => self.insert(parent, name, true),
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
        let mut out = BufWriter::new(fs::File::create(&temporary)?);
        out.write_all(MAGIC)?;
        out.write_all(&FORMAT.to_le_bytes())?;
        out.write_all(&(self.live as u32).to_le_bytes())?;
        let mut remap = vec![NONE; self.entries.len()];
        let mut next = 0u32;
        for (id, entry) in self.entries.iter().enumerate() {
            if entry.flags & DELETED != 0 {
                continue;
            }
            let parent = if entry.parent == NONE { NONE } else { remap[entry.parent as usize] };
            out.write_all(&parent.to_le_bytes())?;
            out.write_all(&[entry.flags & FOLDER])?;
            out.write_all(&entry.name_len.to_le_bytes())?;
            out.write_all(self.name(id as u32).as_bytes())?;
            remap[id] = next;
            next += 1;
        }
        out.into_inner().map_err(|error| error.into_error())?.sync_all()?;
        fs::rename(temporary, file)
    }

    pub fn load(file: &Path) -> io::Result<Self> {
        let data = fs::read(file)?;
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid index file");
        let mut reader = Reader { data: &data, at: 0 };
        if reader.take(4).ok_or_else(invalid)? != MAGIC || reader.u32().ok_or_else(invalid)? != FORMAT {
            return Err(invalid());
        }
        let count = reader.u32().ok_or_else(invalid)? as usize;
        let mut index = Self::default();
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            let parent = reader.u32().ok_or_else(invalid)?;
            let flags = reader.take(1).ok_or_else(invalid)?[0];
            let length = u16::from_le_bytes(reader.take(2).ok_or_else(invalid)?.try_into().unwrap());
            let name = std::str::from_utf8(reader.take(length as usize).ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
            let parent = if parent == NONE {
                NONE
            } else {
                *ids.get(parent as usize).ok_or_else(invalid)?
            };
            ids.push(index.insert(parent, name, flags & FOLDER != 0));
        }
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
    pub folder: bool,
    /// Symbolic links and junctions are indexed but never followed, which avoids cycles.
    pub link: bool,
}

pub fn list(folder: &Path) -> Vec<Child> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let kind = entry.file_type().ok()?;
            Some(Child {
                name: entry.file_name().into_string().ok()?,
                folder: kind.is_dir() || kind.is_symlink_dir(),
                link: kind.is_symlink(),
            })
        })
        .collect()
}

/// Lists `root` and everything below it, parents before children.
pub fn list_tree(root: &Path) -> Vec<(PathBuf, bool)> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(folder) = pending.pop() {
        for child in list(&folder) {
            let path = folder.join(&child.name);
            if child.folder && !child.link {
                pending.push(path.clone());
            }
            found.push((path, child.folder));
        }
    }
    found
}

/// Walks every root in parallel. `roots` holds `(name, path)` pairs such as `("C:", "C:\")`.
pub fn scan(roots: &[(String, PathBuf)], progress: &AtomicU64) -> Index {
    let index = Mutex::new(Index::default());
    rayon::scope(|scope| {
        for (name, path) in roots {
            let id = index.lock().unwrap().insert(NONE, name, true);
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
            .map(|(child, name_key)| index.insert_keyed(id, &child.name, child.folder, *name_key))
            .collect()
    };
    progress.fetch_add(children.len() as u64, Ordering::Relaxed);
    for (child, child_id) in children.into_iter().zip(ids) {
        if child.folder && !child.link {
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
        index.ensure(Path::new(r"Z:\Projeler\Rapor.PDF"), false);
        index.ensure(Path::new(r"Z:\Projeler\görüşme notları.txt"), false);
        index.ensure(Path::new(r"Z:\Belgeler"), true);
        index
    }

    #[test]
    fn builds_paths_and_finds_case_insensitively() {
        let index = sample();
        let id = index.lookup(Path::new(r"z:\projeler\rapor.pdf")).unwrap();
        assert_eq!(index.path(id), r"Z:\Projeler\Rapor.PDF");
        assert_eq!(index.path(index.lookup(Path::new(r"Z:\")).unwrap()), r"Z:\");
        assert!(index.lookup(Path::new(r"\\?\Z:\PROJELER\GÖRÜŞME Notları.TXT")).is_some());
        assert_eq!(index.live(), 5);
    }

    #[test]
    fn removing_a_folder_removes_its_subtree() {
        let mut index = sample();
        let folder = index.lookup(Path::new(r"Z:\Projeler")).unwrap();
        index.remove(folder);
        index.remove_orphans();
        assert_eq!(index.live(), 2);
        assert!(index.lookup(Path::new(r"Z:\Projeler\Rapor.PDF")).is_none());
        index.ensure(Path::new(r"Z:\Projeler\Yeni.txt"), false);
        assert!(index.lookup(Path::new(r"Z:\Projeler\Yeni.txt")).is_some());
        assert_eq!(index.live(), 4);
    }

    #[test]
    fn insert_is_idempotent() {
        let mut index = sample();
        let before = index.len();
        index.ensure(Path::new(r"Z:\PROJELER\rapor.pdf"), false);
        assert_eq!(index.len(), before);
    }

    #[test]
    fn saves_and_loads() {
        let mut index = sample();
        index.remove(index.lookup(Path::new(r"Z:\Belgeler")).unwrap());
        let file = std::env::temp_dir().join(format!("fihrist-index-test-{}.bin", std::process::id()));
        index.save(&file).unwrap();
        let loaded = Index::load(&file).unwrap();
        fs::remove_file(&file).ok();
        assert_eq!(loaded.live(), 4);
        let id = loaded.lookup(Path::new(r"Z:\Projeler\görüşme notları.txt")).unwrap();
        assert_eq!(loaded.path(id), r"Z:\Projeler\görüşme notları.txt");
        assert!(loaded.lookup(Path::new(r"Z:\Belgeler")).is_none());
    }

    #[test]
    fn scans_a_real_folder() {
        let root = std::env::temp_dir().join(format!("fihrist-scan-test-{}", std::process::id()));
        fs::create_dir_all(root.join("a").join("b")).unwrap();
        fs::write(root.join("a").join("b").join("dosya.txt"), b"x").unwrap();
        let roots = [(root.to_str().unwrap().to_owned(), root.clone())];
        let index = scan(&roots, &AtomicU64::new(0));
        fs::remove_dir_all(&root).ok();
        assert_eq!(index.live(), 4);
        let file = (0..index.len() as u32).find(|id| index.name(*id) == "dosya.txt").unwrap();
        assert_eq!(index.path(file), root.join("a").join("b").join("dosya.txt").to_str().unwrap());
    }
}
