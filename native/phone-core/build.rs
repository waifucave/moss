/// Google Play takes a 64-bit library only when it is laid out for memory pages of 16 KB; the NDK's linker lays it out for 4 KB unless it is told.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let target = std::env::var("TARGET").unwrap_or_default();
    if target == "aarch64-linux-android" || target == "x86_64-linux-android" {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
    }
}
