//! Search syntax, a practical subset of Everything's:
//!
//! - `rapor 2024`: every word must appear in the name (case-insensitive)
//! - `"yıllık rapor"`: quotes keep spaces
//! - `*.pdf`, `rapor??.txt`: wildcards match the whole name
//! - `projeler\rapor`: a term with `\` or `/` matches the full path
//! - `ext:pdf;docx`, `file:`, `folder:`, `path:<text>`
//! - `!tmp`: excludes matches

use crate::index::{Index, fold};
#[cfg(test)]
use crate::index::Kind;
use memchr::memmem::Finder;

pub struct Query {
    terms: Vec<Term>,
}

struct Term {
    negate: bool,
    condition: Condition,
}

enum Condition {
    Files,
    Folders,
    Extension(Vec<String>),
    Name(Pattern),
    Path(Pattern),
}

enum Pattern {
    Contains(Box<Finder<'static>>),
    Wildcard(Vec<char>),
}

impl Condition {
    fn cost(&self) -> u8 {
        match self {
            Self::Files | Self::Folders => 0,
            Self::Extension(_) => 1,
            Self::Name(_) => 2,
            Self::Path(_) => 3,
        }
    }
}

impl Pattern {
    fn new(text: &str) -> Self {
        if text.contains(['*', '?']) {
            Self::Wildcard(text.chars().collect())
        } else {
            Self::Contains(Box::new(Finder::new(text.as_bytes()).into_owned()))
        }
    }

    fn matches(&self, text: &str, chars: &mut Vec<char>) -> bool {
        match self {
            Self::Contains(finder) => finder.find(text.as_bytes()).is_some(),
            Self::Wildcard(pattern) => {
                chars.clear();
                chars.extend(text.chars());
                wildcard(pattern, chars)
            }
        }
    }
}

/// Reusable buffers, one set per worker thread.
#[derive(Default)]
pub struct Scratch {
    folded: String,
    path: String,
    folded_path: String,
    chars: Vec<char>,
}

fn tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in text.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    tokens.push(std::mem::take(&mut current));
                }
                started = false;
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        tokens.push(current);
    }
    tokens
}

impl Query {
    pub fn parse(text: &str) -> Self {
        let mut terms = Vec::new();
        let mut buffer = String::new();
        for token in tokens(text) {
            let (negate, token) = match token.strip_prefix('!') {
                Some(rest) if !rest.is_empty() => (true, rest.to_owned()),
                _ => (false, token),
            };
            let token = fold(&token, &mut buffer).to_owned();
            let mut push = |condition| terms.push(Term { negate, condition });
            if let Some(list) = token.strip_prefix("ext:") {
                let list = list
                    .split(';')
                    .map(|ext| ext.trim_start_matches('.').to_owned())
                    .filter(|ext| !ext.is_empty())
                    .collect::<Vec<_>>();
                if !list.is_empty() {
                    push(Condition::Extension(list));
                }
            } else if let Some(rest) = token.strip_prefix("file:") {
                push(Condition::Files);
                if !rest.is_empty() {
                    push(Condition::Name(Pattern::new(rest)));
                }
            } else if let Some(rest) = token.strip_prefix("folder:") {
                push(Condition::Folders);
                if !rest.is_empty() {
                    push(Condition::Name(Pattern::new(rest)));
                }
            } else if let Some(rest) = token.strip_prefix("path:") {
                if !rest.is_empty() {
                    push(Condition::Path(Pattern::new(&rest.replace('/', "\\"))));
                }
            } else if token.contains(['\\', '/']) {
                push(Condition::Path(Pattern::new(&token.replace('/', "\\"))));
            } else if !token.is_empty() {
                push(Condition::Name(Pattern::new(&token)));
            }
        }
        terms.sort_by_key(|term| term.condition.cost());
        Self { terms }
    }

    pub fn matches(&self, index: &Index, id: u32, scratch: &mut Scratch) -> bool {
        let mut path_ready = false;
        for term in &self.terms {
            let hit = match &term.condition {
                Condition::Files => !index.is_folder(id),
                Condition::Folders => index.is_folder(id),
                Condition::Extension(list) => {
                    !index.is_folder(id)
                        && index.name(id).rsplit_once('.').is_some_and(|(_, ext)| {
                            let ext = fold(ext, &mut scratch.folded);
                            list.iter().any(|wanted| wanted == ext)
                        })
                }
                Condition::Name(pattern) => {
                    let name = fold(index.name(id), &mut scratch.folded);
                    pattern.matches(name, &mut scratch.chars)
                }
                Condition::Path(pattern) => {
                    if !path_ready {
                        index.write_path(id, &mut scratch.path);
                        let folded = fold(&scratch.path, &mut scratch.folded).to_owned();
                        scratch.folded_path = folded;
                        path_ready = true;
                    }
                    pattern.matches(&scratch.folded_path, &mut scratch.chars)
                }
            };
            if hit == term.negate {
                return false;
            }
        }
        true
    }
}

/// Whole-text match where `*` is any run of characters and `?` is exactly one.
fn wildcard(pattern: &[char], text: &[char]) -> bool {
    let (mut p, mut t) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, t));
            p += 1;
        } else if let Some((star_p, star_t)) = star {
            p = star_p + 1;
            t = star_t + 1;
            star = Some((star_p, star_t + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn index() -> Index {
        let mut index = Index::default();
        for (path, folder) in [
            (r"C:\Projeler\Yıllık Rapor 2024.PDF", false),
            (r"C:\Projeler\rapor-taslak.docx", false),
            (r"C:\Projeler\Görüşme Notları.txt", false),
            (r"C:\Arşiv\Rapor", true),
            (r"C:\Arşiv\eski.tmp", false),
        ] {
            index.ensure(Path::new(path), if folder { Kind::FOLDER } else { Kind::FILE });
        }
        index
    }

    fn search(text: &str) -> Vec<String> {
        let index = index();
        let query = Query::parse(text);
        let mut scratch = Scratch::default();
        let mut names: Vec<String> = (0..index.len() as u32)
            .filter(|id| index.is_live(*id) && query.matches(&index, *id, &mut scratch))
            .map(|id| index.name(id).to_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn plain_terms_are_case_insensitive_and_combined() {
        assert_eq!(search("RAPOR"), ["Rapor", "Yıllık Rapor 2024.PDF", "rapor-taslak.docx"]);
        assert_eq!(search("rapor 2024"), ["Yıllık Rapor 2024.PDF"]);
        assert_eq!(search("GÖRÜŞME"), ["Görüşme Notları.txt"]);
        assert_eq!(search("\"yıllık rapor\""), ["Yıllık Rapor 2024.PDF"]);
    }

    #[test]
    fn filters_and_wildcards() {
        assert_eq!(search("ext:pdf;docx"), ["Yıllık Rapor 2024.PDF", "rapor-taslak.docx"]);
        assert_eq!(search("*.txt"), ["Görüşme Notları.txt"]);
        assert_eq!(search("rapor folder:"), ["Rapor"]);
        assert_eq!(search("rapor !taslak file:"), ["Yıllık Rapor 2024.PDF"]);
        assert_eq!(search("r?por"), ["Rapor"]);
    }

    #[test]
    fn path_terms() {
        assert_eq!(search(r"arşiv\ ext:tmp"), ["eski.tmp"]);
        assert_eq!(search("path:projeler/rapor"), ["rapor-taslak.docx"]);
    }

    #[test]
    fn wildcard_matching() {
        let check = |p: &str, t: &str| wildcard(&p.chars().collect::<Vec<_>>(), &t.chars().collect::<Vec<_>>());
        assert!(check("*.pdf", "a.pdf"));
        assert!(check("a*b*c", "aXXbYYc"));
        assert!(!check("*.pdf", "a.pdfx"));
        assert!(check("*", ""));
        assert!(!check("?", ""));
    }
}
