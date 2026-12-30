use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use std::{env, error::Error, ffi::OsStr, fs};

fn decoded(path: &OsStr) -> Result<String, Box<dyn Error>> {
    let input = fs::read_to_string(path)?;
    Ok(String::from_utf8(STANDARD.decode(input.trim())?)?)
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [public, package, proof] = args.as_slice() else {
        return Err(
            "Expected the trusted public key file, installer and detached signature".into(),
        );
    };
    let public = PublicKey::decode(&decoded(public)?)?;
    let signature = Signature::decode(&decoded(proof)?)?;
    public.verify(&fs::read(package)?, &signature, false)?;
    Ok(())
}
