use crate::core::errors::{AppError, Result};
use base64::{engine::general_purpose::STANDARD, Engine};

#[cfg(windows)]
fn crypt(input: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: DPAPI only reads the input during this call and allocates the output with LocalAlloc.
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 {
        return Err(AppError::new(
            "API_KEY",
            "Windows could not access this user's saved API key. Enter the key again.",
        ));
    }
    // SAFETY: a successful DPAPI call returns cbData initialized bytes; LocalFree releases that allocation once.
    let bytes = unsafe {
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        bytes
    };
    Ok(bytes)
}

pub(super) fn protect(key: &str) -> Result<String> {
    #[cfg(windows)]
    {
        Ok(STANDARD.encode(crypt(key.as_bytes(), true)?))
    }
    #[cfg(not(windows))]
    {
        let _ = key;
        Err(AppError::new(
            "API_KEY",
            "Use ${env:VARIABLE_NAME} for API keys on this platform.",
        ))
    }
}
pub(super) fn unprotect(value: &str) -> Result<String> {
    let bytes = STANDARD.decode(value).map_err(|_| {
        AppError::new(
            "API_KEY",
            "The saved API key could not be read. Enter it again.",
        )
    })?;
    #[cfg(windows)]
    {
        String::from_utf8(crypt(&bytes, false)?).map_err(|_| {
            AppError::new(
                "API_KEY",
                "The saved API key could not be read. Enter it again.",
            )
        })
    }
    #[cfg(not(windows))]
    {
        let _ = bytes;
        Err(AppError::new(
            "API_KEY",
            "Use an environment variable for this API key.",
        ))
    }
}
