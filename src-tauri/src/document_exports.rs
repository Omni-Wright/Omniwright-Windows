//! Bounded text-first exports. No formulas, macros, external relationships or scripts.
use super::{archive, Result, SAVE};
fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn zip(parts: Vec<(String, String)>) -> Result<Vec<u8>> {
    archive(
        &parts
            .iter()
            .map(|(name, text)| (name.as_str(), text.as_str()))
            .collect::<Vec<_>>(),
    )
}
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOCREL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub(super) fn table(text: &str) -> Result<Vec<Vec<String>>> {
    let mut blocks = Vec::new();
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        if matches!(line.trim(), "```csv" | "```tsv") {
            let delimiter = if line.trim() == "```tsv" { b'\t' } else { b',' };
            let mut body = String::new();
            let mut closed = false;
            for line in lines.by_ref() {
                if line.trim() == "```" {
                    closed = true;
                    break;
                }
                body.push_str(line);
                body.push('\n');
            }
            if !closed {
                return Err("Close the CSV or TSV data block before exporting.");
            }
            blocks.push((delimiter, body));
        }
    }
    if blocks.len() > 1 {
        return Err("Export one CSV or TSV table at a time.");
    }
    let (delimiter, body) = blocks.pop().unwrap_or_else(|| {
        (
            if text.lines().next().unwrap_or_default().contains('\t') {
                b'\t'
            } else {
                b','
            },
            text.into(),
        )
    });
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(delimiter)
        .from_reader(body.as_bytes());
    let mut rows = Vec::new();
    let mut cells = 0;
    for row in reader.records() {
        let row =
            row.map_err(|_| "Use a rectangular CSV or TSV table with correctly quoted fields.")?;
        if row.is_empty()
            || row.len() > 200
            || row.iter().any(|value| value.chars().count() > 32767)
        {
            return Err("Use at most 200 columns and 32767 characters per cell.");
        }
        cells += row.len();
        if cells > 100_000 || rows.len() >= 10_000 {
            return Err("Export at most 10000 rows and 100000 cells.");
        }
        rows.push(row.iter().map(str::to_owned).collect());
    }
    if rows.is_empty() {
        return Err("Return one nonempty CSV or TSV table before exporting.");
    }
    Ok(rows)
}
pub(super) fn csv(text: &str) -> Result<Vec<u8>> {
    let rows = table(text)?;
    let mut writer = csv::WriterBuilder::new().from_writer(Vec::new());
    for row in rows {
        writer
            .write_record(row.iter().map(|value| {
                if value.trim_start().starts_with(['=', '+', '-', '@'])
                    || value.starts_with(['\t', '\r'])
                {
                    format!("'{value}")
                } else {
                    value.clone()
                }
            }))
            .map_err(|_| SAVE)?;
    }
    writer.into_inner().map_err(|_| SAVE)
}
fn column(mut index: usize) -> String {
    let mut result = String::new();
    loop {
        result.insert(0, (b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    result
}
pub(super) fn workbook(text: &str) -> Result<Vec<u8>> {
    let rows = table(text)?;
    let mut sheet = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
    );
    for (index, row) in rows.iter().enumerate() {
        sheet.push_str(&format!("<row r=\"{}\">", index + 1));
        for (col, value) in row.iter().enumerate() {
            sheet.push_str(&format!(
                "<c r=\"{}{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                column(col),
                index + 1,
                xml(value)
            ));
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData></worksheet>");
    zip(vec![
        ("[Content_Types].xml".into(),r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#.into()),
        ("_rels/.rels".into(),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{DOCREL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#)),
        ("xl/workbook.xml".into(),format!(r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="{DOCREL}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>"#)),
        ("xl/_rels/workbook.xml.rels".into(),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{DOCREL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#)),("xl/worksheets/sheet1.xml".into(),sheet)])
}
fn slide_rows(text: &str) -> Result<Vec<Vec<String>>> {
    let mut result = Vec::new();
    let mut current = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line == "---" || line.starts_with("## ") {
            if !current.is_empty() {
                result.push(std::mem::take(&mut current));
            }
            if line == "---" {
                continue;
            }
        }
        if !line.is_empty() {
            current.push(
                line.trim_start_matches('#')
                    .trim()
                    .trim_start_matches("- ")
                    .to_owned(),
            );
        }
    }
    if !current.is_empty() {
        result.push(current);
    }
    if result.is_empty()
        || result.len() > 50
        || result.iter().any(|row| {
            row[0].chars().count() > 100
                || row.len() > 9
                || row.iter().skip(1).any(|line| line.chars().count() > 180)
        })
    {
        return Err("Use up to 50 slides, each starting with ## Title (up to 100 characters), with at most eight body lines of up to 180 characters.");
    }
    Ok(result)
}
fn shape(id: usize, name: &str, y: usize, height: usize, size: usize, lines: &[String]) -> String {
    // Fit the bounded text conservatively; wide scripts consume a full em per character.
    let size = (1200..=size)
        .rev()
        .step_by(100)
        .find(|size| {
            let points = *size as f64 / 100.0;
            let rows = lines
                .iter()
                .map(|line| {
                    let width = line
                        .chars()
                        .map(|c| if c.is_ascii() { 0.65 } else { 1.0 })
                        .sum::<f64>();
                    (width * points / 840.0).ceil().max(1.0)
                })
                .sum::<f64>();
            rows * points * 1.3 <= height as f64 / 12700.0 - 24.0
        })
        .unwrap_or(1200);
    format!(r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="548640" y="{y}"/><a:ext cx="11094720" cy="{height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>{}</p:txBody></p:sp>"#,lines.iter().map(|line|format!(r#"<a:p><a:pPr/><a:r><a:rPr lang="en-US" sz="{size}"><a:solidFill><a:srgbClr val="202124"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>{}</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>"#,xml(line))).collect::<String>())
}
const GROUP: &str = r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>"#;
pub(super) fn presentation(text: &str) -> Result<Vec<u8>> {
    let slides = slide_rows(text)?;
    let mut ids = String::new();
    let mut rels = String::new();
    let mut overrides = String::new();
    let mut parts = Vec::new();
    for (index, lines) in slides.iter().enumerate() {
        let i = index + 1;
        ids.push_str(&format!(r#"<p:sldId id="{}" r:id="rId{i}"/>"#, 255 + i));
        rels.push_str(&format!(
            r#"<Relationship Id="rId{i}" Type="{DOCREL}/slide" Target="slides/slide{i}.xml"/>"#
        ));
        overrides.push_str(&format!(r#"<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#));
        parts.push((format!("ppt/slides/slide{i}.xml"),format!(r#"<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{DOCREL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>{GROUP}{}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#,shape(2,"Title",365760,914400,3200,&lines[..1]),shape(3,"Body",1463040,4754880,2200,&lines[1..]))));
        parts.push((format!("ppt/slides/_rels/slide{i}.xml.rels"),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{DOCREL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#)));
    }
    parts.push(("[Content_Types].xml".into(),format!(r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>{overrides}</Types>"#)));
    parts.push(("_rels/.rels".into(),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{DOCREL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#)));
    parts.push(("ppt/presentation.xml".into(),format!(r#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="{DOCREL}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rMaster"/></p:sldMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#)));
    parts.push(("ppt/_rels/presentation.xml.rels".into(),format!(r#"<Relationships xmlns="{REL}">{rels}<Relationship Id="rMaster" Type="{DOCREL}/slideMaster" Target="slideMasters/slideMaster1.xml"/></Relationships>"#)));
    parts.push(("ppt/slideMasters/slideMaster1.xml".into(),format!(r#"<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{DOCREL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>{GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rLayout"/></p:sldLayoutIdLst><p:txStyles/></p:sldMaster>"#)));
    parts.push(("ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rLayout" Type="{DOCREL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#)));
    parts.push(("ppt/slideLayouts/slideLayout1.xml".into(),format!(r#"<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>{GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#)));
    parts.push(("ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),format!(r#"<Relationships xmlns="{REL}"><Relationship Id="rMaster" Type="{DOCREL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#)));
    zip(parts)
}
pub(super) fn pdf(text: &str) -> Result<Vec<u8>> {
    let executable = browser().ok_or("Install Microsoft Edge or Chromium to export a PDF.")?;
    let temp = tempfile::tempdir().map_err(|_| SAVE)?;
    let html = temp.path().join("document.html");
    let output = temp.path().join("document.pdf");
    std::fs::write(&html,format!(r#"<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>@page{{size:A4;margin:20mm}}body{{font:11pt/1.5 Arial,sans-serif;color:#202124}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}}</style></head><body><pre>{}</pre></body></html>"#,xml(text))).map_err(|_|SAVE)?;
    let url = url::Url::from_file_path(&html).map_err(|_| SAVE)?;
    let mut command = std::process::Command::new(executable);
    command.args([
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-extensions",
        "--no-pdf-header-footer",
        "--host-resolver-rules=MAP * ~NOTFOUND",
    ]);
    command
        .arg(format!(
            "--user-data-dir={}",
            temp.path().join("profile").display()
        ))
        .arg(format!("--print-to-pdf={}", output.display()))
        .arg(url.as_str())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the local PDF renderer.")?;
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err("The local PDF renderer failed.");
                }
                break;
            }
            Ok(None) if start.elapsed() < std::time::Duration::from_secs(30) => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The local PDF renderer did not finish within 30 seconds.");
            }
        }
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(output)
        .and_then(|f| f.take(30_000_001).read_to_end(&mut bytes))
        .map_err(|_| SAVE)?;
    if !bytes.starts_with(b"%PDF-") || bytes.len() > 30_000_000 {
        return Err("The generated PDF could not be verified.");
    }
    Ok(bytes)
}
fn browser() -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    for env in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(env) {
            for relative in [
                "Microsoft/Edge/Application/msedge.exe",
                "Google/Chrome/Application/chrome.exe",
            ] {
                let path = std::path::PathBuf::from(&base).join(relative);
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    for name in [
        "chromium",
        "chromium-browser",
        "google-chrome",
        "microsoft-edge",
    ] {
        if let Ok(path) = which::which(name) {
            return Some(path);
        }
    }
    None
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workbook_and_csv_preserve_literals_and_reject_malformed_tables() {
        let text = "```csv\nName,Value\n\"A,B\",=1+1\n東京,42\n```";
        let bytes = workbook(text).unwrap();
        let read = super::super::office(&bytes, "xlsx").unwrap();
        assert!(read.contains("A,B"));
        assert!(read.contains("=1+1"));
        assert!(read.contains("東京"));
        assert!(String::from_utf8(csv(text).unwrap())
            .unwrap()
            .contains("'=1+1"));
        assert!(workbook("a,b\n1,2,3").is_err());
        assert!(workbook("```csv\na,b").is_err());
    }
    #[test]
    fn presentation_has_valid_parts_and_editable_slides() {
        let bytes = presentation("## A < B\n- First point\n---\n## 東京\n- Second point").unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        for i in 0..zip.len() {
            let mut part = zip.by_index(i).unwrap();
            let mut text = String::new();
            use std::io::Read;
            part.read_to_string(&mut text).unwrap();
            super::super::parse(&text).unwrap();
        }
        assert!(presentation(&format!("## {}", "a".repeat(101))).is_err());
    }
    #[test]
    #[ignore = "Requires an installed Chromium browser; run explicitly for local PDF validation."]
    fn pdf_renderer_preserves_unicode_and_blocks_markup() {
        let bytes = pdf("Hello résumé 東京 Hindi हिन्दी\n<script>alert(1)</script>").unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert!(bytes.ends_with(b"%%EOF\n") || bytes.ends_with(b"%%EOF"));
        if let Some(directory) = std::env::var_os("OMNIWRIGHT_EXPORT_FIXTURE_DIR") {
            let directory = std::path::PathBuf::from(directory).canonicalize().unwrap();
            super::super::save_bytes(&directory.join("text.pdf"), "pdf", &bytes).unwrap();
            super::super::save(
                &directory.join("slides.pptx"),
                "pptx",
                "## A < B\n- First point\n---\n## 東京\n- Second point",
            )
            .unwrap();
            super::super::save(
                &directory.join("table.xlsx"),
                "xlsx",
                "```csv\nName,Value\n\"A,B\",=1+1\n東京,42\n```",
            )
            .unwrap();
        }
    }
}
