// Embeds the sample sounds (../../samples) and, when present, the adb tools
// (../vendor/adb, filled by `npm run prepare_adb`) into the executable, so a
// single EXE works as a portable app without any resource folder next to it.

use std::{env, fs, path::Path};

fn embed_dir(out: &mut String, name: &str, dir: &Path) {
    println!("cargo:rerun-if-changed={}", dir.display());
    out.push_str(&format!("pub static {name}: &[(&str, &[u8])] = &[\n"));
    if let Ok(rd) = fs::read_dir(dir) {
        let mut files: Vec<_> = rd
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .collect();
        files.sort();
        for p in files {
            let file = p.file_name().unwrap().to_string_lossy().to_string();
            let abs = fs::canonicalize(&p).unwrap();
            out.push_str(&format!("    ({file:?}, include_bytes!({:?})),\n", abs.display().to_string()));
        }
    }
    out.push_str("];\n");
}

fn main() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut code = String::new();
    embed_dir(&mut code, "SAMPLES", &manifest.join("../../samples"));
    embed_dir(&mut code, "ADB", &manifest.join("../vendor/adb"));
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("embedded.rs");
    fs::write(out, code).unwrap();
    for f in ["remote.html", "deck.js", "deck.css", "manifest.json", "icon.png"] {
        println!("cargo:rerun-if-changed=../src/web/{f}");
    }
    tauri_build::build()
}
