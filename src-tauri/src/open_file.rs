//! « Ouvrir avec InkFlow » : fichiers PDF reçus en argument de la ligne de commande.
//!
//! Le chemin ne quitte jamais Rust : le JS ne peut lire que les fichiers que le système a transmis
//! au lancement (double-clic, « Ouvrir avec ») ou à une seconde instance. Aucun scope `fs`/asset n'est
//! élargi. Les fichiers reçus sont mis en file ; le JS les consomme un par un (`open_file_peek` puis
//! `open_file_read`), au démarrage ou à la réception de l'événement `inkflow://open-file`.

use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

/// Taille maximale d'un PDF ouvert par argument (200 Mo).
pub const MAX_OPEN_FILE_BYTES: u64 = 200 * 1024 * 1024;
/// Nombre maximal de fichiers en attente (garde-fou contre un enchaînement de lancements).
const MAX_QUEUE_LEN: usize = 20;
/// Événement émis vers le JS quand un fichier arrive pendant que l'application tourne.
pub const OPEN_FILE_EVENT: &str = "inkflow://open-file";

#[derive(Default)]
pub struct PendingOpenFiles {
    inner: Mutex<QueueInner>,
}

#[derive(Default)]
struct QueueInner {
    next_seq: u64,
    queue: VecDeque<(u64, PathBuf)>,
}

#[derive(Clone, serde::Serialize)]
pub struct OpenFileInfo {
    pub seq: u64,
    pub name: String,
}

fn has_pdf_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Document.pdf".to_string())
}

/// Extrait le fichier à ouvrir d'une ligne de commande (le premier élément est l'exécutable).
/// Ignore les options (`-x`, `--x`) ; retient le premier argument qui se termine par `.pdf` ou qui
/// désigne un fichier existant (un fichier d'un autre type sera refusé à la lecture, avec un message).
pub fn file_from_args<S: AsRef<str>>(args: &[S], cwd: Option<&Path>) -> Option<PathBuf> {
    for arg in args.iter().skip(1) {
        let raw = arg.as_ref().trim();
        if raw.is_empty() || raw.starts_with('-') {
            continue;
        }
        let mut path = PathBuf::from(raw);
        if path.is_relative() {
            if let Some(base) = cwd {
                path = base.join(path);
            }
        }
        if has_pdf_extension(&path) || path.is_file() {
            return Some(path);
        }
    }
    None
}

impl PendingOpenFiles {
    /// Met un fichier en attente et retourne ce qui sera annoncé au JS.
    pub fn push(&self, path: PathBuf) -> Option<OpenFileInfo> {
        let mut guard = self.inner.lock().ok()?;
        if guard.queue.len() >= MAX_QUEUE_LEN {
            return None;
        }
        let seq = guard.next_seq;
        guard.next_seq += 1;
        let info = OpenFileInfo { seq, name: file_name_of(&path) };
        guard.queue.push_back((seq, path));
        Some(info)
    }

    fn peek(&self) -> Option<OpenFileInfo> {
        let guard = self.inner.lock().ok()?;
        guard.queue.front().map(|(seq, path)| OpenFileInfo { seq: *seq, name: file_name_of(path) })
    }

    /// Retire de la file le fichier de tête s'il porte ce numéro.
    fn pop_if(&self, seq: u64) -> Option<PathBuf> {
        let mut guard = self.inner.lock().ok()?;
        match guard.queue.front() {
            Some((front, _)) if *front == seq => guard.queue.pop_front().map(|(_, p)| p),
            _ => None,
        }
    }
}

/// Lit un PDF reçu en argument : extension `.pdf`, fichier régulier, taille bornée.
pub fn read_pdf_bounded(path: &Path) -> Result<Vec<u8>, String> {
    let name = file_name_of(path);
    if !has_pdf_extension(path) {
        return Err(format!("« {} » n'est pas un fichier PDF : seul le format .pdf peut être ouvert.", name));
    }
    let file = std::fs::File::open(path)
        .map_err(|e| format!("Impossible d'ouvrir « {} » : {}", name, e))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Impossible de lire « {} » : {}", name, e))?;
    if !meta.is_file() {
        return Err(format!("« {} » n'est pas un fichier.", name));
    }
    if meta.len() > MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "« {} » est trop volumineux ({} Mo) : la limite est de {} Mo.",
            name,
            meta.len() / (1024 * 1024),
            MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    // `take` borne la lecture même si le fichier grossit entre la vérification et la lecture
    file.take(MAX_OPEN_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Erreur de lecture de « {} » : {}", name, e))?;
    if bytes.len() as u64 > MAX_OPEN_FILE_BYTES {
        return Err(format!("« {} » dépasse la limite de {} Mo.", name, MAX_OPEN_FILE_BYTES / (1024 * 1024)));
    }
    Ok(bytes)
}

/// Fichier en attente (sans le retirer de la file) : `null` s'il n'y en a pas.
#[tauri::command]
pub fn open_file_peek(state: State<'_, PendingOpenFiles>) -> Option<OpenFileInfo> {
    state.peek()
}

/// Lit le fichier en attente portant ce numéro et le retire de la file (même en cas d'échec,
/// pour que la file avance). Retourne les octets bruts (ArrayBuffer côté JS).
#[tauri::command]
pub async fn open_file_read(seq: u64, state: State<'_, PendingOpenFiles>) -> Result<Response, String> {
    let path = state
        .pop_if(seq)
        .ok_or_else(|| "Aucun fichier en attente avec ce numéro.".to_string())?;
    let bytes = tauri::async_runtime::spawn_blocking(move || read_pdf_bounded(&path))
        .await
        .map_err(|e| format!("Erreur interne de lecture asynchrone : {}", e))??;
    Ok(Response::new(bytes))
}

/// Appelé par la seconde instance interceptée : met le fichier en file, prévient le JS et
/// ramène la fenêtre principale au premier plan (sans en créer une seconde).
pub fn handle_second_instance(app: &AppHandle, argv: &[String], cwd: &str) {
    if let Some(path) = file_from_args(argv, Some(Path::new(cwd))) {
        if let Some(info) = app.state::<PendingOpenFiles>().push(path) {
            let _ = app.emit(OPEN_FILE_EVENT, info);
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn extrait_le_pdf_et_ignore_les_options() {
        let a = args(&["InkFlow.exe", "--foo", "C:\\docs\\Cours.PDF"]);
        assert_eq!(file_from_args(&a, None), Some(PathBuf::from("C:\\docs\\Cours.PDF")));
    }

    #[test]
    fn sans_argument_rien() {
        assert_eq!(file_from_args(&args(&["InkFlow.exe"]), None), None);
        assert_eq!(file_from_args(&args(&["InkFlow.exe", "--flag", "inconnu"]), None), None);
    }

    #[test]
    fn chemin_relatif_resolu_avec_le_dossier_courant() {
        let a = args(&["InkFlow.exe", "x.pdf"]);
        let p = file_from_args(&a, Some(Path::new("C:\\base"))).unwrap();
        assert_eq!(p, Path::new("C:\\base").join("x.pdf"));
    }

    #[test]
    fn lecture_refuse_un_fichier_non_pdf() {
        let dir = std::env::temp_dir();
        let p = dir.join("inkflow-test-ouvrir-avec.txt");
        std::fs::write(&p, b"hello").unwrap();
        assert!(read_pdf_bounded(&p).unwrap_err().contains("PDF"));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn lecture_pdf_ok_et_manquant_refuse() {
        let dir = std::env::temp_dir();
        let p = dir.join("inkflow-test-ouvrir-avec.pdf");
        std::fs::write(&p, b"%PDF-1.4\n").unwrap();
        assert_eq!(read_pdf_bounded(&p).unwrap(), b"%PDF-1.4\n");
        let _ = std::fs::remove_file(&p);
        assert!(read_pdf_bounded(&p).is_err());
    }

    #[test]
    fn la_file_avance_et_refuse_un_mauvais_numero() {
        let q = PendingOpenFiles::default();
        let a = q.push(PathBuf::from("a.pdf")).unwrap();
        let b = q.push(PathBuf::from("b.pdf")).unwrap();
        assert_eq!(q.peek().unwrap().name, "a.pdf");
        assert!(q.pop_if(b.seq).is_none());
        assert!(q.pop_if(a.seq).is_some());
        assert_eq!(q.peek().unwrap().name, "b.pdf");
    }
}
