use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Descriptor {
    api: u32,
    module: Module,
}

pub(super) fn version(v: &str) -> Option<(u32, u32, u32)> {
    let mut parts = v.split('.');
    let tuple = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    (tuple.0 < 1_000_000
        && tuple.1 <= 9
        && tuple.2 <= 99
        && format!("{}.{}.{}", tuple.0, tuple.1, tuple.2) == v)
        .then_some(tuple)
}
fn digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
// wasm-bindgen changes this one Image snippet directory when the crate version changes.
// None represents a single generated slot and cannot collide with a literal file path.
fn contract_path<'a>(id: &str, path: &'a str) -> Option<&'a str> {
    if id == "image" {
        if let Some(tag) = path
            .strip_prefix("graphics-engines/images/snippets/prompt-router-images-core-")
            .and_then(|s| s.strip_suffix("/js/files.js"))
        {
            if tag.len() == 16
                && tag
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            {
                return None;
            }
        }
    }
    Some(path)
}
fn compatible(base: &Module, d: Descriptor) -> Result<Module> {
    let m = d.module;
    // API 1 patches may replace bytes but cannot introduce new native paths or commands.
    let mut paths: HashSet<_> = base
        .files
        .iter()
        .map(|f| contract_path(&base.id, &f.path))
        .collect();
    if d.api != 1
        || !m.listing.valid()
        || version(&base.version).map(|v| v.0) != version(&m.version).map(|v| v.0)
        || base.id != m.id
        || version(&m.version).is_none()
        || !digest(&m.sha256)
        || m.archive != format!("{}-{}.tar.gz", m.id, m.version)
        || !(1..=MAX_ARCHIVE).contains(&m.bytes)
        || m.files.is_empty()
        || m.files.len() != paths.len()
        || m.files.iter().any(|f| {
            !paths.remove(&contract_path(&m.id, &f.path))
                || !digest(&f.sha256)
                || f.bytes > MAX_ARCHIVE
        })
        || m.files.iter().map(|f| f.bytes).sum::<u64>() > MAX_ARCHIVE
    {
        return Err(error("This plugin requires a different desktop contract."));
    }
    Ok(m)
}
pub(super) async fn fetch(base: &Module, v: &str) -> Result<Module> {
    if v != "latest" && version(v).is_none() {
        return Err(error("Invalid release version."));
    }
    let fail = || error("Could not verify this release with omniwright.in.");
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|_| fail())?
        .get(format!(
            "https://omniwright.in/modules/plugins/{}/{v}.json?listing=1",
            base.id
        ))
        .send()
        .await
        .map_err(|_| fail())?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(fail());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| fail())? {
        if bytes.len() + chunk.len() > 2_000_000 {
            return Err(fail());
        }
        bytes.extend_from_slice(&chunk);
    }
    let m = compatible(base, serde_json::from_slice(&bytes)?)?;
    if v != "latest" && m.version != v {
        return Err(fail());
    }
    Ok(m)
}
pub(super) fn pointer(root: &Path, id: &str) -> PathBuf {
    root.join(format!("selected-{id}"))
}
pub(super) fn dir(root: &Path, m: &Module) -> PathBuf {
    root.join(format!("update-{}-{}", m.id, m.sha256))
}
pub(super) fn select(root: &Path, m: &Module) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(root)?;
    write!(tmp, "{} {}", m.version, m.sha256)?;
    tmp.as_file().sync_all()?;
    tmp.persist(pointer(root, &m.id)).map_err(|e| e.error)?;
    Ok(())
}
fn choice(root: &Path, m: &Module) -> Option<(String, String)> {
    let mut raw = String::new();
    std::fs::File::open(pointer(root, &m.id))
        .ok()?
        .take(100)
        .read_to_string(&mut raw)
        .ok()?;
    let (v, hash) = raw.split_once(' ')?;
    (version(v) > version(&m.version) && digest(hash)).then(|| (v.into(), hash.into()))
}
// A writable pointer is not a trust root. Recheck promoted metadata before using
// any override. Keep the compiled release available if offline or revoked.
pub(super) fn restore(
    root: &Path,
    catalog: &mut Catalog,
    active: &HashSet<String>,
) -> HashMap<String, String> {
    restore_with(root, catalog, active, |m, v| {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()?;
        runtime.block_on(fetch(m, v)).ok()
    })
}
fn restore_with(
    root: &Path,
    catalog: &mut Catalog,
    active: &HashSet<String>,
    resolve: impl Fn(&Module, &str) -> Option<Module> + Send + Copy,
) -> HashMap<String, String> {
    let mut originals = HashMap::new();
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for m in &mut catalog.modules {
            if !active.contains(&m.id) {
                continue;
            }
            let Some((v, hash)) = choice(root, m) else {
                continue;
            };
            handles.push(scope.spawn(move || {
                let next = resolve(m, &v)?;
                let path = dir(root, &next);
                if next.sha256 != hash
                    || !verified(&path, &next)
                    || !next.files.iter().all(|f| {
                        std::fs::File::open(path.join(&f.path)).is_ok_and(|file| {
                            let mut hasher = Sha256::new();
                            std::io::copy(&mut file.take(f.bytes + 1), &mut hasher)
                                .is_ok_and(|n| n == f.bytes)
                                && format!("{:x}", hasher.finalize()) == f.sha256
                        })
                    })
                {
                    return None;
                }
                let original = m.version.clone();
                *m = next;
                Some((m.id.clone(), original))
            }));
        }
        for handle in handles {
            if let Ok(Some((id, v))) = handle.join() {
                originals.insert(id, v);
            }
        }
    });
    originals
}
pub(super) fn cleanup(root: &Path, id: &str) {
    let _ = std::fs::remove_file(pointer(root, id));
    let prefix = format!("update-{id}-");
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_str()
                .and_then(|n| n.strip_prefix(&prefix))
                .is_some_and(digest)
                && entry.file_type().is_ok_and(|t| t.is_dir())
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}
#[cfg(test)]
mod checks {
    use super::*;
    #[test]
    fn approved_upgrade_keeps_base_when_corrupt_offline_or_rolled_back() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let mut next = Module {
            listing: test_listing(),
            id: "code".into(),
            version: "0.3.1".into(),
            files: vec![File {
                path: "demo.js".into(),
                sha256: hash(b"updated"),
                bytes: 7,
            }],
            sha256: "a".repeat(64),
            archive: "code-0.3.1.tar.gz".into(),
            bytes: 20,
        };
        let mut old = next.clone();
        old.version = "0.3.0".into();
        old.sha256 = "b".repeat(64);
        let base = Catalog {
            schema: 1,
            target: MODULE_TARGET.into(),
            host: "0.5.0".into(),
            build: "c".repeat(64),
            bundled: false,
            base_url: "https://omniwright.in/modules".into(),
            modules: vec![old],
        };
        let active = HashSet::from(["code".to_string()]);
        let target = dir(path, &next);
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join(".verified"), &next.sha256).unwrap();
        std::fs::write(target.join("demo.js"), b"updated").unwrap();
        select(path, &next).unwrap();
        let mut live = base.clone();
        let applied = restore_with(path, &mut live, &active, |_, _| Some(next.clone()));
        assert_eq!(applied["code"], "0.3.0");
        assert_eq!(live.modules[0].version, "0.3.1");
        assert!(restore_with(path, &mut base.clone(), &active, |_, _| None).is_empty());
        std::fs::write(target.join("demo.js"), b"corrupt").unwrap();
        assert!(
            restore_with(path, &mut base.clone(), &active, |_, _| Some(next.clone())).is_empty()
        );
        std::fs::remove_file(pointer(path, "code")).unwrap();
        assert!(
            restore_with(path, &mut base.clone(), &active, |_, _| panic!(
                "rolled back release fetched"
            ))
            .is_empty()
        );
        next.version = "1.0.0".into();
        next.archive = "code-1.0.0.tar.gz".into();
        assert!(compatible(
            &base.modules[0],
            Descriptor {
                api: 1,
                module: next
            }
        )
        .is_err())
    }
    #[test]
    fn only_the_image_bindgen_hash_may_change() {
        let snippet = |tag: &str| {
            format!("graphics-engines/images/snippets/prompt-router-images-core-{tag}/js/files.js")
        };
        let old = snippet("784bade576313ba1");
        let new = snippet("10a539eff45b3f95");
        assert_eq!(contract_path("image", &old), contract_path("image", &new));
        assert_ne!(contract_path("code", &old), contract_path("code", &new));
        for bad in [
            snippet("short"),
            snippet("10a539e/../b3f95"),
            snippet("10a539eff45b3f9z"),
            new.replace("files.js", "other.js"),
        ] {
            assert_ne!(contract_path("image", &old), contract_path("image", &bad));
        }
    }

    #[test]
    fn compatible_patches_keep_exact_paths_and_identity() {
        let mut m = Module {
            listing: test_listing(),
            id: "code".into(),
            version: "0.3.1".into(),
            sha256: "a".repeat(64),
            bytes: 100,
            archive: "code-0.3.1.tar.gz".into(),
            files: vec![File {
                path: "assets/code-v1/workspace.js".into(),
                bytes: 100,
                sha256: "b".repeat(64),
            }],
        };
        let mut base = m.clone();
        base.version = "0.3.0".into();
        let root = tempfile::tempdir().unwrap();
        assert!(compatible(
            &base,
            Descriptor {
                api: 1,
                module: m.clone()
            }
        )
        .is_ok());
        select(root.path(), &m).unwrap();
        assert_eq!(choice(root.path(), &base).unwrap().0, "0.3.1");
        assert!(choice(root.path(), &m).is_none());
        assert!(version("0.03.1").is_none());
        assert!(version("1.1.100").is_none());
        assert!(compatible(
            &base,
            Descriptor {
                api: 2,
                module: m.clone()
            }
        )
        .is_err());
        m.files[0].path = "index.html".into();
        assert!(compatible(&base, Descriptor { api: 1, module: m }).is_err());
        cleanup(root.path(), "code");
        assert!(choice(root.path(), &base).is_none())
    }
}
