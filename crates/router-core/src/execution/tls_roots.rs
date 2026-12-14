//! Read-only public CA snapshot for the isolated native Windows browser launcher.
//! Never opens personal Windows certificate stores, exports private keys, or changes trust stores.
use crate::core::errors::{AppError, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{collections::BTreeSet, io::Read, path::Path};
use windows_sys::Win32::Security::Cryptography::*;

fn unavailable() -> AppError {
    AppError::new(
        "TLS_TRUST",
        "Windows trusted certificates could not be loaded for secure sign-in.",
    )
}
struct Store(HCERTSTORE);
impl Drop for Store {
    fn drop(&mut self) {
        unsafe {
            CertCloseStore(self.0, 0);
        }
    }
}
fn certificates(name: &str, location: u32, required: bool) -> Result<BTreeSet<Vec<u8>>> {
    let name = name.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    // READONLY prevents trust-store updates; OPEN_EXISTING prevents creation.
    let handle = unsafe {
        CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            0,
            0,
            location | CERT_STORE_READONLY_FLAG | CERT_STORE_OPEN_EXISTING_FLAG,
            name.as_ptr().cast(),
        )
    };
    if handle.is_null() {
        let error = unsafe { windows_sys::Win32::Foundation::GetLastError() };
        let missing = matches!(
            error,
            windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND
                | windows_sys::Win32::Foundation::ERROR_PATH_NOT_FOUND
        ) || error == windows_sys::Win32::Foundation::CRYPT_E_NOT_FOUND as u32;
        return if required || !missing {
            Err(unavailable())
        } else {
            Ok(BTreeSet::new())
        };
    }
    let store = Store(handle);
    let mut result = BTreeSet::new();
    let mut context = std::ptr::null_mut();
    loop {
        // Enumeration releases the preceding public certificate context.
        context = unsafe { CertEnumCertificatesInStore(store.0, context) };
        if context.is_null() {
            let error = unsafe { windows_sys::Win32::Foundation::GetLastError() };
            if error != windows_sys::Win32::Foundation::CRYPT_E_NOT_FOUND as u32
                && error != windows_sys::Win32::Foundation::ERROR_NO_MORE_FILES
            {
                return Err(unavailable());
            }
            break;
        }
        let certificate = unsafe { &*context };
        if certificate.cbCertEncoded > 0 && !certificate.pbCertEncoded.is_null() {
            result.insert(
                unsafe {
                    std::slice::from_raw_parts(
                        certificate.pbCertEncoded,
                        certificate.cbCertEncoded as usize,
                    )
                }
                .to_vec(),
            );
        }
    }
    Ok(result)
}
fn extra_certificates(reader: impl Read) -> Result<BTreeSet<Vec<u8>>> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    let mut bytes = Vec::new();
    reader
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unavailable())?;
    if bytes.len() as u64 > LIMIT {
        return Err(unavailable());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| unavailable())?;
    let blocks = regex::Regex::new(
        r"(?s)-----BEGIN CERTIFICATE-----\s*([A-Za-z0-9+/=\r\n\s]+?)\s*-----END CERTIFICATE-----",
    )
    .unwrap();
    let mut certificates = BTreeSet::new();
    for block in blocks.captures_iter(text) {
        let encoded = block[1]
            .chars()
            .filter(|character| !character.is_whitespace())
            .collect::<String>();
        certificates.insert(STANDARD.decode(encoded).map_err(|_| unavailable())?);
    }
    Ok(certificates)
}
pub(super) fn snapshot(path: &Path) -> Result<()> {
    let mut roots = BTreeSet::new();
    let mut disallowed = BTreeSet::new();
    for location in [
        CERT_SYSTEM_STORE_CURRENT_USER,
        CERT_SYSTEM_STORE_LOCAL_MACHINE,
    ] {
        roots.extend(certificates("ROOT", location, true)?);
        disallowed.extend(certificates("Disallowed", location, false)?);
    }
    // Preserve explicit CA-file configuration, importing only public CERTIFICATE
    // blocks even if that file contains unrelated PEM material.
    if let Some(extra) = std::env::var_os("SSL_CERT_FILE").filter(|value| !value.is_empty()) {
        roots.extend(extra_certificates(
            std::fs::File::open(extra).map_err(|_| unavailable())?,
        )?);
    }
    roots.retain(|root| !disallowed.contains(root));
    if roots.is_empty() {
        return Err(unavailable());
    }
    let mut pem = String::new();
    for certificate in roots {
        pem.push_str("-----BEGIN CERTIFICATE-----\n");
        for line in STANDARD.encode(certificate).as_bytes().chunks(64) {
            pem.push_str(std::str::from_utf8(line).unwrap());
            pem.push('\n');
        }
        pem.push_str("-----END CERTIFICATE-----\n");
    }
    std::fs::write(path, pem)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    #[test]
    fn configured_bundle_rejects_oversized_files_and_does_not_export_private_pem_blocks() {
        let secret = b"-----BEGIN PRIVATE KEY-----\ncHJpdmF0ZQ==\n-----END PRIVATE KEY-----\n";
        assert!(super::extra_certificates(&secret[..]).unwrap().is_empty());
        assert!(
            super::extra_certificates(std::io::repeat(b'A').take(4 * 1024 * 1024 + 1)).is_err()
        );
    }
    #[test]
    fn system_trust_snapshot_contains_parseable_public_certificates_only() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("roots.pem");
        let system_root = std::env::var_os("SystemRoot");
        super::snapshot(&path).unwrap();
        let bytes = std::fs::read(path).unwrap();
        assert!(!reqwest::Certificate::from_pem_bundle(&bytes)
            .unwrap()
            .is_empty());
        let text = std::str::from_utf8(&bytes).unwrap();
        assert!(!text.contains("PRIVATE KEY"));
        assert_eq!(std::env::var_os("SystemRoot"), system_root);
    }
}
