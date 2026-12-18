//! Build script: compiles the formally verified C-ABI safety kernel with
//! `gcc -std=c11 -O2 -Wall -Wextra -Werror`, archives it with `ar` into
//! `libopspulse_safety_kernel.a`, and links it statically into this crate.
//!
//! Zero external crates are used (std-only), so no network access is required.

use std::path::PathBuf;
use std::process::Command;

/// Walk upward from the crate manifest directory looking for the repository
/// root that contains `safety/c_abi/opspulse_safety_kernel.c`.
fn find_repo_root() -> Option<PathBuf> {
    let mut dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").ok()?);
    for _ in 0..10 {
        let candidate = dir
            .join("safety")
            .join("c_abi")
            .join("opspulse_safety_kernel.c");
        if candidate.is_file() {
            return Some(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn run(cmd: &mut Command, label: &str) {
    match cmd.status() {
        Ok(status) if status.success() => {}
        Ok(status) => panic!("{label} failed with exit status {status}"),
        Err(err) => panic!("{label} could not be executed: {err}"),
    }
}

fn main() {
    let manifest_dir = PathBuf::from(
        std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set by cargo"),
    );
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR must be set by cargo"));

    let root = find_repo_root().unwrap_or_else(|| {
        panic!(
            "unable to locate safety/c_abi/opspulse_safety_kernel.c by walking up from {}",
            manifest_dir.display()
        )
    });

    let c_dir = root.join("safety").join("c_abi");
    let c_src = c_dir.join("opspulse_safety_kernel.c");
    let c_hdr = c_dir.join("opspulse_safety_kernel.h");

    let cc = std::env::var("CC").unwrap_or_else(|_| "gcc".to_string());
    let ar = std::env::var("AR").unwrap_or_else(|_| "ar".to_string());

    let obj = out_dir.join("opspulse_safety_kernel.o");
    let archive = out_dir.join("libopspulse_safety_kernel.a");

    // Remove any stale archive so `ar rcs` cannot retain obsolete members.
    let _ = std::fs::remove_file(&archive);

    run(
        Command::new(&cc)
            .arg("-std=c11")
            .arg("-O2")
            .arg("-Wall")
            .arg("-Wextra")
            .arg("-Werror")
            .arg("-fno-strict-aliasing")
            .arg("-I")
            .arg(&c_dir)
            .arg("-c")
            .arg(&c_src)
            .arg("-o")
            .arg(&obj),
        "gcc compile of opspulse_safety_kernel.c",
    );

    run(
        Command::new(&ar)
            .arg("rcs")
            .arg(&archive)
            .arg(&obj),
        "ar archive of libopspulse_safety_kernel.a",
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=opspulse_safety_kernel");

    println!("cargo:rerun-if-changed={}", c_src.display());
    println!("cargo:rerun-if-changed={}", c_hdr.display());
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=CC");
    println!("cargo:rerun-if-env-changed=AR");
}
