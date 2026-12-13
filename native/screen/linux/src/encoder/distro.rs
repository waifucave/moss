//! The package that gives H.264 video on this system, from /etc/os-release, for the line a stills stream says it with.
//! MOSS downloads nothing: the line only names what the person can install.

fn field(os_release: &str, key: &str) -> String {
    for line in os_release.lines() {
        if let Some(v) = line.strip_prefix(key).and_then(|r| r.strip_prefix('=')) {
            return v.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase();
        }
    }
    String::new()
}

/// The openh264 package of this system, or None when the table has no entry for it.
fn lookup(os_release: &str) -> Option<String> {
    let id = field(os_release, "ID");
    let like = field(os_release, "ID_LIKE");
    let version = field(os_release, "VERSION_ID");
    let major = version.split('.').next().unwrap_or("");
    let in_family = |name: &str| id == name || like.split_whitespace().any(|w| w == name);
    match id.as_str() {
        "ubuntu" => match version.as_str() {
            "22.04" | "22.10" | "23.04" => return Some("libopenh264-6".into()),
            "23.10" | "24.04" | "24.10" | "25.04" | "25.10" => return Some("libopenh264-7".into()),
            _ => {}
        },
        "debian" => match major {
            "11" => return Some("libopenh264-6".into()),
            "12" => return Some("libopenh264-7".into()),
            "13" => return Some("libopenh264-8".into()),
            _ => {}
        },
        _ => {}
    }
    if in_family("fedora") || in_family("arch") || in_family("suse") || in_family("opensuse") || id.starts_with("opensuse") {
        return Some("openh264".into());
    }
    None
}

pub fn openh264_package(os_release: &str) -> Option<String> {
    lookup(os_release)
}

/// "install libopenh264-7 for smooth video", or the general form when the system is not in the table.
pub fn install_advice(pkg: &Option<String>) -> String {
    match pkg {
        Some(p) => format!("install {p} for smooth video"),
        None => "install your system's openh264 package for smooth video".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pkg(s: &str) -> String {
        install_advice(&openh264_package(s))
    }

    #[test]
    fn debian_and_ubuntu_by_release() {
        assert_eq!(pkg("ID=ubuntu\nVERSION_ID=\"24.04\"\nID_LIKE=debian"), "install libopenh264-7 for smooth video");
        assert_eq!(pkg("ID=ubuntu\nVERSION_ID=\"22.04\""), "install libopenh264-6 for smooth video");
        assert_eq!(pkg("ID=debian\nVERSION_ID=\"12\""), "install libopenh264-7 for smooth video");
        assert_eq!(pkg("ID=debian\nVERSION_ID=\"11\""), "install libopenh264-6 for smooth video");
    }

    #[test]
    fn fedora_arch_and_suse() {
        assert_eq!(pkg("ID=fedora\nVERSION_ID=40"), "install openh264 for smooth video");
        assert_eq!(pkg("ID=arch"), "install openh264 for smooth video");
        assert_eq!(pkg("ID=manjaro\nID_LIKE=arch"), "install openh264 for smooth video");
        assert_eq!(pkg("ID=\"opensuse-tumbleweed\"\nID_LIKE=\"opensuse suse\""), "install openh264 for smooth video");
    }

    #[test]
    fn an_unknown_system_gets_the_general_line() {
        assert_eq!(pkg("ID=ubuntu\nVERSION_ID=\"18.04\""), "install your system's openh264 package for smooth video");
        assert_eq!(pkg("ID=linuxmint\nID_LIKE=\"ubuntu debian\"\nVERSION_ID=\"21\""), "install your system's openh264 package for smooth video");
        assert_eq!(pkg(""), "install your system's openh264 package for smooth video");
    }

    #[test]
    fn the_stills_line_says_why_and_what_to_install() {
        let l = super::super::stills_line("ID=ubuntu\nVERSION_ID=\"24.04\"", true);
        assert!(l.contains("no H.264 encoder") && l.contains("still pictures at half size"));
        assert!(l.contains("install libopenh264-7 for smooth video"));
        assert!(l.contains("graphics driver can encode H.264"));
        assert!(!super::super::stills_line("", false).contains("graphics driver"));
    }
}
