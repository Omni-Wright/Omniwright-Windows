//! Local, bounded document snapshots. Never execute macros, resolve links or evaluate formulas.
use base64::{engine::general_purpose::STANDARD, Engine};
use roxmltree::{Document, Node};
use std::io::{Cursor, Read, Write};
use tauri_plugin_dialog::DialogExt;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

type Result<T> = std::result::Result<T, &'static str>;
#[path = "document_exports.rs"]
mod exports;
const INVALID: &str =
    "This document is damaged, encrypted or unsupported. Export an unlocked copy and try again.";
const LIMIT: &str =
    "This document is too large. Attach a smaller extract or export selected rows as CSV.";
const MAX: usize = 120_000;

struct Office<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    remaining: usize,
}
impl Office<'_> {
    fn part(&mut self, name: &str) -> Result<String> {
        let mut part = self.zip.by_name(name).map_err(|_| INVALID)?;
        if part.size() > self.remaining as u64 || part.size() > 4_000_000 {
            return Err(LIMIT);
        }
        let mut xml = String::new();
        (&mut part)
            .take(4_000_001)
            .read_to_string(&mut xml)
            .map_err(|_| INVALID)?;
        if xml.len() > 4_000_000 || xml.len() > self.remaining {
            return Err(LIMIT);
        }
        self.remaining -= xml.len();
        Ok(xml)
    }
}
fn parse(xml: &str) -> Result<Document<'_>> {
    Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 150_000,
            ..Default::default()
        },
    )
    .map_err(|_| INVALID)
}
fn tag(node: Node<'_, '_>, name: &str) -> bool {
    node.is_element() && node.tag_name().name() == name
}
fn text(node: Node<'_, '_>) -> String {
    node.descendants()
        .filter(|n| tag(*n, "t"))
        .filter_map(|n| n.text())
        .collect()
}
fn append(out: &mut String, s: &str) -> Result<()> {
    if out.len() + s.len() > MAX {
        return Err(LIMIT);
    }
    out.push_str(s);
    Ok(())
}
fn office(bytes: &[u8], kind: &str) -> Result<String> {
    let mut book = Office {
        zip: ZipArchive::new(Cursor::new(bytes)).map_err(|_| INVALID)?,
        remaining: 12_000_000,
    };
    if book.zip.len() > 1500 {
        return Err(LIMIT);
    }
    let mut out = String::new();
    if kind == "docx" {
        let xml = book.part("word/document.xml")?;
        let doc = parse(&xml)?;
        let body = doc.descendants().find(|n| tag(*n, "body")).ok_or(INVALID)?;
        let mut paragraph = false;
        for node in body.descendants().filter(|n| n.is_element()) {
            match node.tag_name().name() {
                "p" => {
                    if paragraph {
                        append(&mut out, "\n")?;
                    }
                    paragraph = true;
                }
                "t" => append(&mut out, node.text().unwrap_or(""))?,
                "tab" => append(&mut out, "\t")?,
                "br" => append(&mut out, "\n")?,
                _ => {}
            }
        }
        if paragraph {
            append(&mut out, "\n")?;
        }
    } else {
        let shared = if book.zip.index_for_name("xl/sharedStrings.xml").is_some() {
            let xml = book.part("xl/sharedStrings.xml")?;
            let doc = parse(&xml)?;
            doc.root_element()
                .children()
                .filter(|n| tag(*n, "si"))
                .map(text)
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        let workbook = book.part("xl/workbook.xml")?;
        let relations = book.part("xl/_rels/workbook.xml.rels")?;
        let rels = parse(&relations)?;
        let doc = parse(&workbook)?;
        let sheets = doc
            .descendants()
            .filter(|n| tag(*n, "sheet"))
            .collect::<Vec<_>>();
        if sheets.len() > 50 {
            return Err(LIMIT);
        }
        let mut skipped = 0;
        let mut cells = 0;
        for sheet in sheets {
            if sheet.attribute("state").unwrap_or("visible") != "visible" {
                skipped += 1;
                continue;
            }
            let id = sheet
                .attributes()
                .find(|a| a.name() == "id")
                .ok_or(INVALID)?
                .value();
            let target = rels
                .root_element()
                .children()
                .find(|n| n.attribute("Id") == Some(id))
                .and_then(|n| n.attribute("Target"))
                .ok_or(INVALID)?;
            let path = target.strip_prefix("/xl/").unwrap_or(target);
            if !path.starts_with("worksheets/") || path.contains("..") || !path.ends_with(".xml") {
                return Err(INVALID);
            }
            let xml = book.part(&format!("xl/{path}"))?;
            let data = parse(&xml)?;
            append(
                &mut out,
                &format!("\nSheet {}\n", sheet.attribute("name").ok_or(INVALID)?),
            )?;
            let mut hidden = Vec::new();
            for col in data
                .descendants()
                .filter(|n| tag(*n, "col") && matches!(n.attribute("hidden"), Some("1" | "true")))
            {
                let number = |key: &str| {
                    col.attribute(key)
                        .and_then(|v| v.parse::<u32>().ok())
                        .ok_or(INVALID)
                };
                hidden.push(number("min")?..=number("max")?);
                if hidden.len() > 256 {
                    return Err(LIMIT);
                }
                skipped += 1;
            }
            for row in data.descendants().filter(|n| tag(*n, "row")) {
                if matches!(row.attribute("hidden"), Some("1" | "true")) {
                    skipped += 1;
                    continue;
                }
                for cell in row.children().filter(|n| tag(*n, "c")) {
                    let addr = cell.attribute("r").ok_or(INVALID)?;
                    let mut column = 0u32;
                    for c in addr.bytes().take_while(u8::is_ascii_uppercase) {
                        column = column * 26 + u32::from(c - b'A' + 1);
                        if column > 16384 {
                            return Err(INVALID);
                        }
                    }
                    if column == 0 {
                        return Err(INVALID);
                    }
                    if hidden.iter().any(|range| range.contains(&column)) {
                        continue;
                    }
                    let v = cell
                        .children()
                        .find(|n| tag(*n, "v"))
                        .and_then(|n| n.text())
                        .unwrap_or("");
                    let inline;
                    let value = match cell.attribute("t") {
                        Some("s") => shared
                            .get(v.parse::<usize>().map_err(|_| INVALID)?)
                            .ok_or(INVALID)?
                            .as_str(),
                        Some("inlineStr") => {
                            inline = text(cell);
                            &inline
                        }
                        _ if v.is_empty() && cell.children().any(|n| tag(n, "f")) => {
                            "[no cached formula value]"
                        }
                        _ => v,
                    };
                    if value.is_empty() {
                        continue;
                    }
                    append(&mut out, addr)?;
                    append(&mut out, " = ")?;
                    append(&mut out, value)?;
                    append(&mut out, "\n")?;
                    cells += 1;
                }
            }
        }
        if cells == 0 {
            return Err("No readable cells on visible sheets.");
        }
        if skipped > 0 {
            append(&mut out, "\nHidden sheets, rows or columns omitted.\n")?
        }
    }
    if out.trim().is_empty() {
        return Err("No readable text in the document body.");
    }
    Ok(out)
}

fn table(bytes: &[u8], delimiter: u8) -> Result<String> {
    let mut csv = csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(delimiter)
        .from_reader(bytes);
    let mut result = String::new();
    for (i, row) in csv.records().enumerate() {
        let row = row.map_err(|_| "Use UTF-8 and a consistent number of columns in each row.")?;
        if row.len() > 512 || i >= 5000 {
            return Err(LIMIT);
        }
        let values: Vec<_> = row.iter().collect();
        append(
            &mut result,
            &format!(
                "Row {} {}\n",
                i + 1,
                serde_json::to_string(&values).map_err(|_| INVALID)?
            ),
        )?;
    }
    if result.is_empty() {
        return Err("The table is empty.");
    }
    Ok(result)
}

#[tauri::command]
pub async fn read_document(kind: String, data: String) -> Result<String> {
    if data.len() > 14_000_000 {
        return Err(LIMIT);
    }
    tokio::task::spawn_blocking(move || {
        let bytes = STANDARD.decode(data).map_err(|_| INVALID)?;
        match kind.as_str() {
            "xlsx" | "docx" => office(&bytes, &kind),
            "csv" | "tsv" if bytes.len() <= 1_000_000 => {
                table(&bytes, if kind == "csv" { b',' } else { b'\t' })
            }
            "csv" | "tsv" => Err(LIMIT),
            _ => Err(INVALID),
        }
    })
    .await
    .map_err(|_| INVALID)?
}

const SAVE: &str =
    "Could not save the file. Choose a new file name in a writable folder with enough space.";
fn archive(parts: &[(&str, &str)]) -> Result<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in parts {
        writer
            .start_file(*name, SimpleFileOptions::default())
            .map_err(|_| SAVE)?;
        writer.write_all(content.as_bytes()).map_err(|_| SAVE)?;
    }
    Ok(writer.finish().map_err(|_| SAVE)?.into_inner())
}
fn word(text: &str) -> Result<Vec<u8>> {
    let mut doc = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    for line in text.split('\n') {
        let clean = line
            .trim_end_matches('\r')
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        doc.push_str(r#"<w:p><w:r><w:t xml:space="preserve">"#);
        doc.push_str(&clean);
        doc.push_str("</w:t></w:r></w:p>");
        if doc.len() > 4_000_000 {
            return Err("Too many paragraphs for Word export. Choose Markdown or text.");
        }
    }
    doc.push_str("</w:body></w:document>");
    archive(&[
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
        ),
        ("word/document.xml", &doc),
    ])
}
fn save(path: &std::path::Path, format: &str, text: &str) -> Result<()> {
    let bytes = match format {
        "txt" | "md" => text.as_bytes().to_vec(),
        "docx" => word(text)?,
        "pdf" => exports::pdf(text)?,
        "pptx" => exports::presentation(text)?,
        "xlsx" => exports::workbook(text)?,
        "csv" => exports::csv(text)?,
        _ => return Err(SAVE),
    };
    save_bytes(path, format, &bytes)
}
pub(crate) fn save_bytes(path: &std::path::Path, format: &str, bytes: &[u8]) -> Result<()> {
    if !path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(format))
    {
        return Err("Keep the extension of the selected format.");
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(SAVE)?).map_err(|_| SAVE)?;
    tmp.write_all(bytes).map_err(|_| SAVE)?;
    tmp.as_file().sync_all().map_err(|_| SAVE)?;
    tmp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "The file already exists. Save a new copy under another name."
        } else {
            SAVE
        }
    })?;
    let mut file =
        std::fs::File::open(path).map_err(|_| "File written but could not be verified.")?;
    let mut buffer = [0u8; 16 * 1024];
    for chunk in bytes.chunks(buffer.len()) {
        let actual = &mut buffer[..chunk.len()];
        if file.read_exact(actual).is_err() || actual != chunk {
            return Err("The saved copy could not be verified.");
        }
    }
    if !matches!(file.read(&mut buffer[..1]), Ok(0)) {
        return Err("The saved copy could not be verified.");
    }
    Ok(())
}
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtworkSource {
    id: String,
    revision: i64,
    #[serde(skip_serializing)]
    restore_id: Option<String>,
    #[serde(default, skip_serializing)]
    editor: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum ArtworkExport {
    Project { path: String, source: ArtworkSource },
    File(String),
}

async fn finish_export(
    db: &crate::database::Database,
    source: Option<ArtworkSource>,
    write: impl FnOnce() -> Result<()> + Send + 'static,
) -> Result<()> {
    db.call(move |connection| {
        if let Some(source) = source {
            let current: bool = connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM design_projects
                 WHERE id=? AND revision=? AND CASE ?
                   WHEN 'ui-ux' THEN kind IN ('ui-ux','app','website')
                   WHEN 'video' THEN kind='video'
                   WHEN 'images' THEN kind IN ('images','vector-graphics','pixel-graphics')
                   ELSE 0 END
                 AND (SELECT value FROM application_settings WHERE id='restore-origin:v1') IS ?)",
                rusqlite::params![
                    source.id,
                    source.revision,
                    source.editor.as_deref().unwrap_or("images"),
                    source.restore_id
                ],
                |row| row.get(0),
            )?;
            if !current {
                return Ok(Err(
                    "The saved artwork changed. Export again from its current revision.",
                ));
            }
        }
        Ok(write())
    })
    .await
    .map_err(|_| "This export could not finish in its original account session.")?
}

#[tauri::command]
pub async fn export_artwork(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    name: String,
    data: String,
    source: Option<ArtworkSource>,
) -> Result<Option<ArtworkExport>> {
    tokio::task::spawn_blocking(move || {
        let extension = name.rsplit_once('.').ok_or(SAVE)?.1.to_ascii_lowercase();
        let format = extension.as_str();
        let supported = match source.as_ref().and_then(|s| s.editor.as_deref()) {
            Some("ui-ux") => matches!(
                format,
                "studio" | "json" | "png" | "jpg" | "jpeg" | "svg" | "pdf" | "webp" | "zip"
            ),
            Some("video") => matches!(
                format,
                "mp4"
                    | "webm"
                    | "vtt"
                    | "srt"
                    | "wav"
                    | "mov"
                    | "gif"
                    | "fcproj"
                    | "png"
                    | "jpg"
                    | "zip"
            ),
            Some(_) => false,
            None => matches!(
                format,
                "png" | "jpg" | "svg" | "psd" | "owphoto" | "owimage"
            ),
        };
        if !supported
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
            || name.len() > 1024
            || data.is_empty()
            || data.len() > 192_000_000
        {
            return Err("Choose a supported artwork file up to 144 MB.");
        }
        let bytes = STANDARD.decode(data).map_err(|_| SAVE)?;
        let dialog = app.dialog().file();
        let path = if source.as_ref().is_some_and(|s| s.editor.is_some()) {
            // Show the exact leaf before selection and never accept a path from the editor.
            if name.ends_with([' ', '.'])
                || name.starts_with('.')
                || name.contains(['<', '>', '"', '|', '?', '*'])
            {
                return Err("Use a simple export file name without reserved characters.");
            }
            let folder = dialog
                .set_title(format!("Choose a folder for {name} (new file only)"))
                .blocking_pick_folder();
            let Some(folder) = folder else {
                return Ok(None);
            };
            folder.into_path().map_err(|_| SAVE)?.join(&name)
        } else {
            let file = dialog
                .add_filter("Artwork", &[format])
                .set_file_name(&name)
                .blocking_save_file();
            let Some(file) = file else { return Ok(None) };
            let mut path = file.into_path().map_err(|_| SAVE)?;
            if path.extension().is_none() {
                path.set_extension(format);
            }
            path
        };
        let destination = path.clone();
        let format = format.to_owned();
        tauri::async_runtime::block_on(finish_export(&state.db, source.clone(), move || {
            save_bytes(&destination, &format, &bytes)
        }))?;
        let path = path.to_string_lossy().into_owned();
        Ok(Some(match source {
            Some(source) => ArtworkExport::Project { path, source },
            None => ArtworkExport::File(path),
        }))
    })
    .await
    .map_err(|_| SAVE)?
}
#[tauri::command]
pub async fn export_response(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    format: String,
    text: String,
) -> Result<Option<String>> {
    if text.trim().is_empty()
        || text.len() > 2_000_000
        || text.chars().any(|c| {
            matches!(c, '\u{fffe}' | '\u{ffff}')
                || (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        })
    {
        return Err("Choose a nonempty text response up to 2 MB without control characters.");
    }
    let title = match format.as_str() {
        "docx" => "Word document",
        "pdf" => "PDF text document",
        "pptx" => "PowerPoint text slides",
        "xlsx" => "Excel table",
        "csv" => "CSV table",
        "md" => "Markdown",
        "txt" => "Text",
        _ => return Err(SAVE),
    };
    tokio::task::spawn_blocking(move || {
        let file = app
            .dialog()
            .file()
            .add_filter(title, &[format.as_str()])
            .set_file_name(format!("Omniwright response.{format}"))
            .blocking_save_file();
        let Some(file) = file else { return Ok(None) };
        let mut path = file.into_path().map_err(|_| SAVE)?;
        if path.extension().is_none() {
            path.set_extension(&format);
        }
        let destination = path.clone();
        tauri::async_runtime::block_on(finish_export(&state.db, None, move || {
            save(&destination, &format, &text)
        }))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| SAVE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn delayed_exports_cannot_commit_after_logout_or_relogin() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let captured = db.pin().unwrap();
        db.switch_owner(None, 0).await.unwrap();
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        let artwork = root.path().join("late.png");
        let target = artwork.clone();
        assert!(finish_export(&captured, None, move || save_bytes(
            &target, "png", b"private"
        ))
        .await
        .is_err());
        assert!(!artwork.exists());
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let response = root.path().join("late.txt");
        let target = response.clone();
        assert!(
            finish_export(&captured, None, move || save(&target, "txt", "private"))
                .await
                .is_err()
        );
        assert!(!response.exists());
        let target = response.clone();
        finish_export(&db.pin().unwrap(), None, move || {
            save(&target, "txt", "approved")
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read_to_string(response).unwrap(), "approved");
        db.close().await;
    }

    #[tokio::test]
    async fn artwork_export_rechecks_the_saved_source_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("artwork-test"), u64::MAX)
            .await
            .unwrap();
        let owner = db.pin().unwrap();
        let project = owner
            .create_design("Test image".into(), "".into(), "images".into())
            .await
            .unwrap();
        let path = root.path().join("pending.owimage");
        let target = path.clone();
        let old = ArtworkSource {
            id: project.info.id.clone(),
            revision: project.revision,
            restore_id: None,
            editor: None,
        };
        let saved = owner
            .save_design(project.info.id, project.revision, project.document)
            .await
            .unwrap();
        assert!(finish_export(&owner, Some(old), move || save_bytes(
            &target, "owimage", b"stale"
        ))
        .await
        .unwrap_err()
        .contains("artwork changed"));
        assert!(!path.exists());

        owner.call(|c| {
            c.execute("INSERT INTO application_settings(id,value) VALUES('restore-origin:v1','new-restore')", [])?;
            Ok(())
        }).await.unwrap();
        let prior_restore = ArtworkSource {
            id: saved.info.id.clone(),
            revision: saved.revision,
            restore_id: None,
            editor: None,
        };
        let target = path.clone();
        assert!(
            finish_export(&owner, Some(prior_restore), move || save_bytes(
                &target,
                "owimage",
                b"old restore"
            ))
            .await
            .is_err()
        );
        assert!(!path.exists());
        let current = ArtworkSource {
            id: saved.info.id,
            revision: saved.revision,
            restore_id: Some("new-restore".into()),
            editor: None,
        };
        let target = path.clone();
        finish_export(&owner, Some(current), move || {
            save_bytes(&target, "owimage", b"saved")
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"saved");
        db.close().await;
    }

    #[tokio::test]
    async fn editor_copies_require_the_saved_workspace_and_preserve_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(dir.path())
            .await
            .unwrap();
        db.switch_owner(Some("saved-fixture"), u64::MAX)
            .await
            .unwrap();
        let owner = db.pin().unwrap();
        for (editor, extension) in [("ui-ux", "studio"), ("video", "mp4")] {
            let project = owner
                .create_design("Export fixture".into(), "".into(), editor.into())
                .await
                .unwrap();
            let path = dir.path().join(format!("approved.{extension}"));
            let source = ArtworkSource {
                id: project.info.id,
                revision: project.revision,
                restore_id: None,
                editor: Some(editor.into()),
            };
            let mut foreign = source.clone();
            foreign.editor = Some("images".into());
            let target = path.clone();
            assert!(finish_export(&owner, Some(foreign), move || save_bytes(
                &target, extension, b"wrong"
            ))
            .await
            .is_err());
            assert!(!path.exists());
            let target = path.clone();
            finish_export(&owner, Some(source.clone()), move || {
                save_bytes(&target, extension, b"approved")
            })
            .await
            .unwrap();
            let target = path.clone();
            assert!(finish_export(&owner, Some(source), move || save_bytes(
                &target,
                extension,
                b"replacement"
            ))
            .await
            .is_err());
            assert_eq!(std::fs::read(path).unwrap(), b"approved");
        }
        db.close().await;
    }

    #[test]
    fn binary_artwork_is_verified_without_replacing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Layers.owimage");
        let bytes = [0, 128, 255, 10, 0];
        assert!(save_bytes(&path, "png", &bytes).is_err());
        save_bytes(&path, "owimage", &bytes).unwrap();
        assert!(save_bytes(&path, "owimage", &[1]).is_err());
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }
    #[test]
    fn export_reopens_and_never_replaces_existing_work() {
        let dir = tempfile::tempdir().unwrap();
        let body = "First <row> & notes\n  résumé — 東京";
        for format in ["md", "txt", "docx"] {
            let path = dir.path().join(format!("report.{format}"));
            save(&path, format, body).unwrap();
            assert!(save(&path, format, "other").is_err());
            let bytes = std::fs::read(&path).unwrap();
            if format == "docx" {
                assert_eq!(office(&bytes, "docx").unwrap(), format!("{body}\n"))
            } else {
                assert_eq!(bytes, body.as_bytes())
            }
        }
        assert!(save(&dir.path().join("no.exe"), "txt", body).is_err());
    }
    #[test]
    fn workbook_matches_visible_sheets_and_skips_hidden_data() {
        let input=archive(&[
         ("xl/workbook.xml",r#"<workbook xmlns:r="r"><sheets><sheet name="Sales" r:id="rId8"/><sheet name="Private" r:id="rId9" state="veryHidden"/></sheets></workbook>"#),
         ("xl/_rels/workbook.xml.rels",r#"<Relationships><Relationship Id="rId8" Target="worksheets/sheet2.xml"/></Relationships>"#),
         ("xl/sharedStrings.xml","<sst><si><t>Revenue</t></si></sst>"),
         ("xl/worksheets/sheet2.xml",r#"<worksheet><cols><col min="2" max="2" hidden="1"/></cols><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>secret</v></c><c r="C1"><f>1+3</f><v>4</v></c></row><row hidden="1"><c r="A2"><v>secret</v></c></row></sheetData></worksheet>"#)
        ]).unwrap();
        let result = office(&input, "xlsx").unwrap();
        assert!(result.contains("A1 = Revenue") && result.contains("C1 = 4"));
        assert!(!result.contains("secret") && !result.contains("Private"));
        assert!(office(&input, "docx").is_err());
        assert!(office(b"nope", "xlsx").is_err());
        assert!(parse("<!DOCTYPE doc [<!ENTITY ext 'x'>]><doc>&ext;</doc>").is_err());
    }
    #[test]
    fn quote_aware_table_rejects_mismatched_rows() {
        assert_eq!(
            table(b"item,quantity\n\"desk, blue\",2", b',').unwrap(),
            "Row 1 [\"item\",\"quantity\"]\nRow 2 [\"desk, blue\",\"2\"]\n"
        );
        assert!(table(b"a,b\nc", b',').is_err());
        assert!(table(&vec![b'a'; MAX + 1], b',').is_err());
    }
}
