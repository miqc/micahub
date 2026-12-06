//! Build do backend.
//!
//! No toolchain GNU (`x86_64-pc-windows-gnu`) o `webview2-com-sys` linka o
//! WebView2 dinamicamente (`#[link(name = "WebView2Loader.dll")]`), então a
//! `WebView2Loader.dll` precisa estar ao lado do `MicaHub.exe` em tempo de
//! execução. O `tauri-bundler` inclui essa DLL no instalador NSIS copiando-a
//! do diretório de saída do perfil (`target/<perfil>/WebView2Loader.dll`).
//!
//! O `tauri-build` tenta copiá-la do `OUT_DIR` do `webview2-com-sys`, mas faz
//! isso dentro do build script deste pacote, que o Cargo não ordena depois do
//! build script da dependência: num build limpo este script pode rodar antes e
//! a cópia é pulada sem aviso — o NSIS então sai sem a DLL e o aplicativo não
//! inicia depois de instalado. Declarar `webview2-com-sys` como
//! build-dependency garante a ordem; abaixo a DLL é copiada e validada antes
//! de o Tauri empacotar.

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        stage_webview2_loader();
    }

    tauri_build::build()
}

/// Copia a `WebView2Loader.dll` da arquitetura alvo para o diretório de saída
/// do perfil e confere que ela é uma DLL PE da arquitetura esperada.
fn stage_webview2_loader() {
    use std::env;
    use std::ffi::OsStr;
    use std::fs;
    use std::path::{Path, PathBuf};

    let (arch_dir, machine) = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => ("x64", 0x8664_u16),
        Ok("x86") => ("x86", 0x014c_u16),
        Ok("aarch64") => ("arm64", 0xaa64_u16),
        Ok(other) => panic!("arquitetura `{other}` não é suportada pelo WebView2"),
        Err(_) => panic!("CARGO_CFG_TARGET_ARCH não definido"),
    };

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR não definido"));
    let target_dir = out_dir
        .ancestors()
        .find(|path| path.file_name() == Some(OsStr::new("build")))
        .and_then(Path::parent)
        .expect("OUT_DIR fora do diretório de build do Cargo");
    let build_dir = target_dir.join("build");

    let source = find_loader(&build_dir, arch_dir).unwrap_or_else(|| {
        panic!(
            "WebView2Loader.dll ({arch_dir}) não encontrada em {}.\n\
             O toolchain GNU carrega essa DLL em tempo de execução: sem ela ao lado do \
             MicaHub.exe o aplicativo não inicia após a instalação.\n\
             Confira se `webview2-com-sys` está nas build-dependencies e se o build da \
             dependência concluiu.",
            build_dir.display()
        )
    });

    let destination = target_dir.join("WebView2Loader.dll");
    fs::copy(&source, &destination).unwrap_or_else(|error| {
        panic!(
            "não foi possível copiar {} para {}: {error}",
            source.display(),
            destination.display()
        )
    });

    let bytes = fs::read(&destination).expect("WebView2Loader.dll ilegível");
    match pe_machine(&bytes) {
        Some(found) if found == machine => {}
        Some(found) => panic!(
            "WebView2Loader.dll em {} tem arquitetura 0x{found:04x}, esperada 0x{machine:04x} ({arch_dir})",
            destination.display()
        ),
        None => panic!(
            "{} não é uma DLL PE válida; o empacotamento seria feito com um arquivo inválido",
            destination.display()
        ),
    }
}

/// Procura a DLL no `OUT_DIR` do `webview2-com-sys`. Cobre o layout estável
/// (`build/webview2-com-sys-<hash>/out`) e o novo
/// (`build/webview2-com-sys/<hash>/out`).
fn find_loader(build_dir: &std::path::Path, arch_dir: &str) -> Option<std::path::PathBuf> {
    use std::fs;
    use std::path::{Path, PathBuf};

    fn in_package(package: &Path, arch_dir: &str) -> Option<PathBuf> {
        let path = package
            .join("out")
            .join(arch_dir)
            .join("WebView2Loader.dll");
        path.is_file().then_some(path)
    }

    for entry in fs::read_dir(build_dir).ok()?.flatten() {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with("webview2-com-sys")
        {
            continue;
        }

        let package = entry.path();
        if let Some(path) = in_package(&package, arch_dir) {
            return Some(path);
        }
        if let Ok(hashes) = fs::read_dir(&package) {
            for hash in hashes.flatten() {
                if let Some(path) = in_package(&hash.path(), arch_dir) {
                    return Some(path);
                }
            }
        }
    }

    None
}

/// Lê o campo `Machine` do cabeçalho PE (0x8664 x64, 0x014c x86, 0xaa64 ARM64).
fn pe_machine(bytes: &[u8]) -> Option<u16> {
    if bytes.len() < 0x40 || &bytes[..2] != b"MZ" {
        return None;
    }
    let offset = u32::from_le_bytes(bytes[0x3c..0x40].try_into().ok()?) as usize;
    let header = bytes.get(offset..offset + 6)?;
    if &header[..4] != b"PE\0\0" {
        return None;
    }
    Some(u16::from_le_bytes([header[4], header[5]]))
}
