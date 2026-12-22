// Media Foundation (mfplat.dll) is missing on Windows N editions that lack Microsoft's Media Feature Pack. Linked the usual way,
// the program would not start there at all. It is delay-loaded instead: the helper checks that the DLL loads before it calls
// anything from it, and answers with still pictures when it does not.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bin=moss-screen=/DELAYLOAD:mfplat.dll");
        println!("cargo:rustc-link-arg-bin=moss-screen=delayimp.lib");
    }
}
