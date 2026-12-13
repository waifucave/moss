//! Key maps, from the protocol's key codes (macOS Carbon `kVK_*`: `packages/protocol/src/screen.ts` keeps them) to
//! Windows virtual-key codes and to Linux evdev codes (an X11 XTEST keycode is the evdev code plus 8). The codes name
//! physical positions of the ANSI layout, as evdev's do; the computer's own layout turns a position into a character.
//!
//! Modifiers: control to Ctrl, option to Alt, command to Win (Windows) or Super (Linux), shift to Shift. A phone's
//! hardware keyboard sending Command as Ctrl is the viewers' job, not this map's. A code with no entry is `None`: it is
//! refused, never guessed. Each row names its constants as the system headers do (`kVK_*`, `VK_*`, `KEY_*`), and a test
//! checks them against the header of the machine it runs on when `MOSS_KEYMAP_HEADERS=1`.

use crate::input::Modifier;

/// A Windows key: its virtual-key code, and whether `SendInput` needs `KEYEVENTF_EXTENDEDKEY` for it (the navigation
/// cluster, the arrows, the right-hand Ctrl and Alt, the Windows keys, keypad Enter and Divide, NumLock, the media keys).
/// Return and keypad Enter are both `VK_RETURN`; the extended bit tells them apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct WinKey {
    pub vk: u16,
    pub extended: bool,
}

/// One row of the table. A zero `win_vk` or `ev` means the target has no such key.
#[derive(Debug, Clone, Copy)]
pub struct Key {
    pub mac: u16,
    pub mac_name: &'static str,
    pub win_vk: u16,
    pub win_name: &'static str,
    pub win_extended: bool,
    pub ev: u16,
    pub ev_name: &'static str,
}

const fn k(mac: u16, mac_name: &'static str, win_vk: u16, win_name: &'static str, win_extended: bool, ev: u16, ev_name: &'static str) -> Key {
    Key { mac, mac_name, win_vk, win_name, win_extended, ev, ev_name }
}

/// Every key the maps know. Letters and digits name the Windows key as its character: WinUser.h has no `VK_A`.
pub const KEYS: &[Key] = &[
    k(0x00, "kVK_ANSI_A", 0x41, "'A'", false, 30, "KEY_A"),
    k(0x01, "kVK_ANSI_S", 0x53, "'S'", false, 31, "KEY_S"),
    k(0x02, "kVK_ANSI_D", 0x44, "'D'", false, 32, "KEY_D"),
    k(0x03, "kVK_ANSI_F", 0x46, "'F'", false, 33, "KEY_F"),
    k(0x04, "kVK_ANSI_H", 0x48, "'H'", false, 35, "KEY_H"),
    k(0x05, "kVK_ANSI_G", 0x47, "'G'", false, 34, "KEY_G"),
    k(0x06, "kVK_ANSI_Z", 0x5A, "'Z'", false, 44, "KEY_Z"),
    k(0x07, "kVK_ANSI_X", 0x58, "'X'", false, 45, "KEY_X"),
    k(0x08, "kVK_ANSI_C", 0x43, "'C'", false, 46, "KEY_C"),
    k(0x09, "kVK_ANSI_V", 0x56, "'V'", false, 47, "KEY_V"),
    k(0x0B, "kVK_ANSI_B", 0x42, "'B'", false, 48, "KEY_B"),
    k(0x0C, "kVK_ANSI_Q", 0x51, "'Q'", false, 16, "KEY_Q"),
    k(0x0D, "kVK_ANSI_W", 0x57, "'W'", false, 17, "KEY_W"),
    k(0x0E, "kVK_ANSI_E", 0x45, "'E'", false, 18, "KEY_E"),
    k(0x0F, "kVK_ANSI_R", 0x52, "'R'", false, 19, "KEY_R"),
    k(0x10, "kVK_ANSI_Y", 0x59, "'Y'", false, 21, "KEY_Y"),
    k(0x11, "kVK_ANSI_T", 0x54, "'T'", false, 20, "KEY_T"),
    k(0x1F, "kVK_ANSI_O", 0x4F, "'O'", false, 24, "KEY_O"),
    k(0x20, "kVK_ANSI_U", 0x55, "'U'", false, 22, "KEY_U"),
    k(0x22, "kVK_ANSI_I", 0x49, "'I'", false, 23, "KEY_I"),
    k(0x23, "kVK_ANSI_P", 0x50, "'P'", false, 25, "KEY_P"),
    k(0x25, "kVK_ANSI_L", 0x4C, "'L'", false, 38, "KEY_L"),
    k(0x26, "kVK_ANSI_J", 0x4A, "'J'", false, 36, "KEY_J"),
    k(0x28, "kVK_ANSI_K", 0x4B, "'K'", false, 37, "KEY_K"),
    k(0x2D, "kVK_ANSI_N", 0x4E, "'N'", false, 49, "KEY_N"),
    k(0x2E, "kVK_ANSI_M", 0x4D, "'M'", false, 50, "KEY_M"),
    k(0x12, "kVK_ANSI_1", 0x31, "'1'", false, 2, "KEY_1"),
    k(0x13, "kVK_ANSI_2", 0x32, "'2'", false, 3, "KEY_2"),
    k(0x14, "kVK_ANSI_3", 0x33, "'3'", false, 4, "KEY_3"),
    k(0x15, "kVK_ANSI_4", 0x34, "'4'", false, 5, "KEY_4"),
    k(0x17, "kVK_ANSI_5", 0x35, "'5'", false, 6, "KEY_5"),
    k(0x16, "kVK_ANSI_6", 0x36, "'6'", false, 7, "KEY_6"),
    k(0x1A, "kVK_ANSI_7", 0x37, "'7'", false, 8, "KEY_7"),
    k(0x1C, "kVK_ANSI_8", 0x38, "'8'", false, 9, "KEY_8"),
    k(0x19, "kVK_ANSI_9", 0x39, "'9'", false, 10, "KEY_9"),
    k(0x1D, "kVK_ANSI_0", 0x30, "'0'", false, 11, "KEY_0"),
    k(0x18, "kVK_ANSI_Equal", 0xBB, "VK_OEM_PLUS", false, 13, "KEY_EQUAL"),
    k(0x1B, "kVK_ANSI_Minus", 0xBD, "VK_OEM_MINUS", false, 12, "KEY_MINUS"),
    k(0x1E, "kVK_ANSI_RightBracket", 0xDD, "VK_OEM_6", false, 27, "KEY_RIGHTBRACE"),
    k(0x21, "kVK_ANSI_LeftBracket", 0xDB, "VK_OEM_4", false, 26, "KEY_LEFTBRACE"),
    k(0x27, "kVK_ANSI_Quote", 0xDE, "VK_OEM_7", false, 40, "KEY_APOSTROPHE"),
    k(0x29, "kVK_ANSI_Semicolon", 0xBA, "VK_OEM_1", false, 39, "KEY_SEMICOLON"),
    k(0x2A, "kVK_ANSI_Backslash", 0xDC, "VK_OEM_5", false, 43, "KEY_BACKSLASH"),
    k(0x2B, "kVK_ANSI_Comma", 0xBC, "VK_OEM_COMMA", false, 51, "KEY_COMMA"),
    k(0x2C, "kVK_ANSI_Slash", 0xBF, "VK_OEM_2", false, 53, "KEY_SLASH"),
    k(0x2F, "kVK_ANSI_Period", 0xBE, "VK_OEM_PERIOD", false, 52, "KEY_DOT"),
    k(0x32, "kVK_ANSI_Grave", 0xC0, "VK_OEM_3", false, 41, "KEY_GRAVE"),
    k(0x0A, "kVK_ISO_Section", 0xE2, "VK_OEM_102", false, 86, "KEY_102ND"),
    k(0x24, "kVK_Return", 0x0D, "VK_RETURN", false, 28, "KEY_ENTER"),
    k(0x30, "kVK_Tab", 0x09, "VK_TAB", false, 15, "KEY_TAB"),
    k(0x31, "kVK_Space", 0x20, "VK_SPACE", false, 57, "KEY_SPACE"),
    k(0x33, "kVK_Delete", 0x08, "VK_BACK", false, 14, "KEY_BACKSPACE"),
    k(0x35, "kVK_Escape", 0x1B, "VK_ESCAPE", false, 1, "KEY_ESC"),
    k(0x39, "kVK_CapsLock", 0x14, "VK_CAPITAL", false, 58, "KEY_CAPSLOCK"),
    k(0x36, "kVK_RightCommand", 0x5C, "VK_RWIN", true, 126, "KEY_RIGHTMETA"),
    k(0x37, "kVK_Command", 0x5B, "VK_LWIN", true, 125, "KEY_LEFTMETA"),
    k(0x38, "kVK_Shift", 0xA0, "VK_LSHIFT", false, 42, "KEY_LEFTSHIFT"),
    k(0x3A, "kVK_Option", 0xA4, "VK_LMENU", false, 56, "KEY_LEFTALT"),
    k(0x3B, "kVK_Control", 0xA2, "VK_LCONTROL", false, 29, "KEY_LEFTCTRL"),
    k(0x3C, "kVK_RightShift", 0xA1, "VK_RSHIFT", false, 54, "KEY_RIGHTSHIFT"),
    k(0x3D, "kVK_RightOption", 0xA5, "VK_RMENU", true, 100, "KEY_RIGHTALT"),
    k(0x3E, "kVK_RightControl", 0xA3, "VK_RCONTROL", true, 97, "KEY_RIGHTCTRL"),
    k(0x7A, "kVK_F1", 0x70, "VK_F1", false, 59, "KEY_F1"),
    k(0x78, "kVK_F2", 0x71, "VK_F2", false, 60, "KEY_F2"),
    k(0x63, "kVK_F3", 0x72, "VK_F3", false, 61, "KEY_F3"),
    k(0x76, "kVK_F4", 0x73, "VK_F4", false, 62, "KEY_F4"),
    k(0x60, "kVK_F5", 0x74, "VK_F5", false, 63, "KEY_F5"),
    k(0x61, "kVK_F6", 0x75, "VK_F6", false, 64, "KEY_F6"),
    k(0x62, "kVK_F7", 0x76, "VK_F7", false, 65, "KEY_F7"),
    k(0x64, "kVK_F8", 0x77, "VK_F8", false, 66, "KEY_F8"),
    k(0x65, "kVK_F9", 0x78, "VK_F9", false, 67, "KEY_F9"),
    k(0x6D, "kVK_F10", 0x79, "VK_F10", false, 68, "KEY_F10"),
    k(0x67, "kVK_F11", 0x7A, "VK_F11", false, 87, "KEY_F11"),
    k(0x6F, "kVK_F12", 0x7B, "VK_F12", false, 88, "KEY_F12"),
    k(0x69, "kVK_F13", 0x7C, "VK_F13", false, 183, "KEY_F13"),
    k(0x6B, "kVK_F14", 0x7D, "VK_F14", false, 184, "KEY_F14"),
    k(0x71, "kVK_F15", 0x7E, "VK_F15", false, 185, "KEY_F15"),
    k(0x6A, "kVK_F16", 0x7F, "VK_F16", false, 186, "KEY_F16"),
    k(0x40, "kVK_F17", 0x80, "VK_F17", false, 187, "KEY_F17"),
    k(0x4F, "kVK_F18", 0x81, "VK_F18", false, 188, "KEY_F18"),
    k(0x50, "kVK_F19", 0x82, "VK_F19", false, 189, "KEY_F19"),
    k(0x5A, "kVK_F20", 0x83, "VK_F20", false, 190, "KEY_F20"),
    k(0x73, "kVK_Home", 0x24, "VK_HOME", true, 102, "KEY_HOME"),
    k(0x74, "kVK_PageUp", 0x21, "VK_PRIOR", true, 104, "KEY_PAGEUP"),
    k(0x75, "kVK_ForwardDelete", 0x2E, "VK_DELETE", true, 111, "KEY_DELETE"),
    k(0x77, "kVK_End", 0x23, "VK_END", true, 107, "KEY_END"),
    k(0x79, "kVK_PageDown", 0x22, "VK_NEXT", true, 109, "KEY_PAGEDOWN"),
    k(0x7B, "kVK_LeftArrow", 0x25, "VK_LEFT", true, 105, "KEY_LEFT"),
    k(0x7C, "kVK_RightArrow", 0x27, "VK_RIGHT", true, 106, "KEY_RIGHT"),
    k(0x7D, "kVK_DownArrow", 0x28, "VK_DOWN", true, 108, "KEY_DOWN"),
    k(0x7E, "kVK_UpArrow", 0x26, "VK_UP", true, 103, "KEY_UP"),
    k(0x72, "kVK_Help", 0x2D, "VK_INSERT", true, 110, "KEY_INSERT"),
    k(0x41, "kVK_ANSI_KeypadDecimal", 0x6E, "VK_DECIMAL", false, 83, "KEY_KPDOT"),
    k(0x43, "kVK_ANSI_KeypadMultiply", 0x6A, "VK_MULTIPLY", false, 55, "KEY_KPASTERISK"),
    k(0x45, "kVK_ANSI_KeypadPlus", 0x6B, "VK_ADD", false, 78, "KEY_KPPLUS"),
    k(0x47, "kVK_ANSI_KeypadClear", 0x90, "VK_NUMLOCK", true, 69, "KEY_NUMLOCK"),
    k(0x4B, "kVK_ANSI_KeypadDivide", 0x6F, "VK_DIVIDE", true, 98, "KEY_KPSLASH"),
    k(0x4C, "kVK_ANSI_KeypadEnter", 0x0D, "VK_RETURN", true, 96, "KEY_KPENTER"),
    k(0x4E, "kVK_ANSI_KeypadMinus", 0x6D, "VK_SUBTRACT", false, 74, "KEY_KPMINUS"),
    k(0x51, "kVK_ANSI_KeypadEquals", 0, "", false, 117, "KEY_KPEQUAL"),
    k(0x52, "kVK_ANSI_Keypad0", 0x60, "VK_NUMPAD0", false, 82, "KEY_KP0"),
    k(0x53, "kVK_ANSI_Keypad1", 0x61, "VK_NUMPAD1", false, 79, "KEY_KP1"),
    k(0x54, "kVK_ANSI_Keypad2", 0x62, "VK_NUMPAD2", false, 80, "KEY_KP2"),
    k(0x55, "kVK_ANSI_Keypad3", 0x63, "VK_NUMPAD3", false, 81, "KEY_KP3"),
    k(0x56, "kVK_ANSI_Keypad4", 0x64, "VK_NUMPAD4", false, 75, "KEY_KP4"),
    k(0x57, "kVK_ANSI_Keypad5", 0x65, "VK_NUMPAD5", false, 76, "KEY_KP5"),
    k(0x58, "kVK_ANSI_Keypad6", 0x66, "VK_NUMPAD6", false, 77, "KEY_KP6"),
    k(0x59, "kVK_ANSI_Keypad7", 0x67, "VK_NUMPAD7", false, 71, "KEY_KP7"),
    k(0x5B, "kVK_ANSI_Keypad8", 0x68, "VK_NUMPAD8", false, 72, "KEY_KP8"),
    k(0x5C, "kVK_ANSI_Keypad9", 0x69, "VK_NUMPAD9", false, 73, "KEY_KP9"),
    k(0x5F, "kVK_JIS_KeypadComma", 0, "", false, 121, "KEY_KPCOMMA"),
    k(0x48, "kVK_VolumeUp", 0xAF, "VK_VOLUME_UP", true, 115, "KEY_VOLUMEUP"),
    k(0x49, "kVK_VolumeDown", 0xAE, "VK_VOLUME_DOWN", true, 114, "KEY_VOLUMEDOWN"),
    k(0x4A, "kVK_Mute", 0xAD, "VK_VOLUME_MUTE", true, 113, "KEY_MUTE"),
    k(0x6E, "kVK_ContextualMenu", 0x5D, "VK_APPS", true, 127, "KEY_COMPOSE"),
];

fn row(mac_code: u16) -> Option<&'static Key> {
    KEYS.iter().find(|k| k.mac == mac_code)
}

/// The Windows key for a protocol key code.
pub fn mac_to_windows(code: u16) -> Option<WinKey> {
    row(code).filter(|k| k.win_vk != 0).map(|k| WinKey { vk: k.win_vk, extended: k.win_extended })
}

/// The Linux evdev code (`KEY_*`) for a protocol key code.
pub fn mac_to_evdev(code: u16) -> Option<u16> {
    row(code).map(|k| k.ev).filter(|e| *e != 0)
}

/// The X11 keycode (what XTEST takes) for a protocol key code: evdev plus 8.
pub fn mac_to_x11_keycode(code: u16) -> Option<u16> {
    mac_to_evdev(code).map(|e| e + 8)
}

/// The key a modifier is pressed with on Windows: the left-hand one (Command is the left Windows key).
pub fn modifier_to_windows(m: Modifier) -> WinKey {
    match m {
        Modifier::Shift => WinKey { vk: 0xA0, extended: false },
        Modifier::Control => WinKey { vk: 0xA2, extended: false },
        Modifier::Option => WinKey { vk: 0xA4, extended: false },
        Modifier::Command => WinKey { vk: 0x5B, extended: true },
    }
}

/// The key a modifier is pressed with on Linux, as an evdev code: the left-hand one (Command is the left Super key).
pub fn modifier_to_evdev(m: Modifier) -> u16 {
    match m {
        Modifier::Shift => 42,
        Modifier::Control => 29,
        Modifier::Option => 56,
        Modifier::Command => 125,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    fn win(code: u16) -> Option<(u16, bool)> {
        mac_to_windows(code).map(|w| (w.vk, w.extended))
    }

    #[test]
    fn letters() {
        let letters = [
            (0x00, 'A', 30), (0x0B, 'B', 48), (0x08, 'C', 46), (0x02, 'D', 32), (0x0E, 'E', 18), (0x03, 'F', 33), (0x05, 'G', 34),
            (0x04, 'H', 35), (0x22, 'I', 23), (0x26, 'J', 36), (0x28, 'K', 37), (0x25, 'L', 38), (0x2E, 'M', 50), (0x2D, 'N', 49),
            (0x1F, 'O', 24), (0x23, 'P', 25), (0x0C, 'Q', 16), (0x0F, 'R', 19), (0x01, 'S', 31), (0x11, 'T', 20), (0x20, 'U', 22),
            (0x09, 'V', 47), (0x0D, 'W', 17), (0x07, 'X', 45), (0x10, 'Y', 21), (0x06, 'Z', 44),
        ];
        for (mac, ch, ev) in letters {
            assert_eq!(win(mac), Some((ch as u16, false)), "{ch}");
            assert_eq!(mac_to_evdev(mac), Some(ev), "{ch}");
            assert_eq!(mac_to_x11_keycode(mac), Some(ev + 8), "{ch}");
        }
    }

    #[test]
    fn digits() {
        let digits = [(0x1D, '0', 11), (0x12, '1', 2), (0x13, '2', 3), (0x14, '3', 4), (0x15, '4', 5), (0x17, '5', 6), (0x16, '6', 7), (0x1A, '7', 8), (0x1C, '8', 9), (0x19, '9', 10)];
        for (mac, ch, ev) in digits {
            assert_eq!(win(mac), Some((ch as u16, false)), "{ch}");
            assert_eq!(mac_to_evdev(mac), Some(ev), "{ch}");
        }
    }

    #[test]
    fn function_keys() {
        let f1_to_f12 = [0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F];
        for (i, mac) in f1_to_f12.into_iter().enumerate() {
            assert_eq!(win(mac), Some((0x70 + i as u16, false)), "F{}", i + 1);
        }
        for (i, mac) in [0x69, 0x6B, 0x71, 0x6A, 0x40, 0x4F, 0x50, 0x5A].into_iter().enumerate() {
            assert_eq!(win(mac), Some((0x7C + i as u16, false)), "F{}", i + 13);
            assert_eq!(mac_to_evdev(mac), Some(183 + i as u16), "F{}", i + 13);
        }
        assert_eq!(mac_to_evdev(0x7A), Some(59));
        assert_eq!(mac_to_evdev(0x6D), Some(68));
        assert_eq!(mac_to_evdev(0x67), Some(87));
        assert_eq!(mac_to_evdev(0x6F), Some(88));
    }

    #[test]
    fn arrows_and_the_navigation_cluster_are_extended_on_windows() {
        // Left, Right, Down, Up, Home, End, PageUp, PageDown, ForwardDelete.
        let nav = [(0x7B, 0x25, 105), (0x7C, 0x27, 106), (0x7D, 0x28, 108), (0x7E, 0x26, 103), (0x73, 0x24, 102), (0x77, 0x23, 107), (0x74, 0x21, 104), (0x79, 0x22, 109), (0x75, 0x2E, 111)];
        for (mac, vk, ev) in nav {
            assert_eq!(win(mac), Some((vk, true)), "{mac:#x}");
            assert_eq!(mac_to_evdev(mac), Some(ev), "{mac:#x}");
        }
    }

    #[test]
    fn return_tab_escape_space_and_delete() {
        assert_eq!(win(0x24), Some((0x0D, false)));
        assert_eq!(win(0x30), Some((0x09, false)));
        assert_eq!(win(0x35), Some((0x1B, false)));
        assert_eq!(win(0x31), Some((0x20, false)));
        assert_eq!(win(0x33), Some((0x08, false))); // Delete is the Mac's backspace
        assert_eq!(mac_to_evdev(0x24), Some(28));
        assert_eq!(mac_to_evdev(0x30), Some(15));
        assert_eq!(mac_to_evdev(0x35), Some(1));
        assert_eq!(mac_to_evdev(0x31), Some(57));
        assert_eq!(mac_to_evdev(0x33), Some(14));
    }

    #[test]
    fn keypad() {
        for (i, mac) in [0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5B, 0x5C].into_iter().enumerate() {
            assert_eq!(win(mac), Some((0x60 + i as u16, false)), "keypad {i}");
        }
        assert_eq!(mac_to_evdev(0x52), Some(82));
        assert_eq!(mac_to_evdev(0x59), Some(71));
        assert_eq!(win(0x43), Some((0x6A, false)));
        assert_eq!(win(0x45), Some((0x6B, false)));
        assert_eq!(win(0x4E), Some((0x6D, false)));
        assert_eq!(win(0x41), Some((0x6E, false)));
        assert_eq!(win(0x4B), Some((0x6F, true)));
        assert_eq!(win(0x4C), Some((0x0D, true))); // keypad Enter: VK_RETURN, extended
        assert_eq!(win(0x47), Some((0x90, true))); // Clear sits where NumLock does
        assert_eq!(mac_to_evdev(0x4C), Some(96));
        assert_eq!(mac_to_evdev(0x47), Some(69));
        // Windows has no keypad equals; Linux does.
        assert_eq!(win(0x51), None);
        assert_eq!(mac_to_evdev(0x51), Some(117));
    }

    #[test]
    fn punctuation_of_the_ansi_layout() {
        let punct = [
            (0x18, 0xBB, 13), (0x1B, 0xBD, 12), (0x1E, 0xDD, 27), (0x21, 0xDB, 26), (0x27, 0xDE, 40), (0x29, 0xBA, 39),
            (0x2A, 0xDC, 43), (0x2B, 0xBC, 51), (0x2C, 0xBF, 53), (0x2F, 0xBE, 52), (0x32, 0xC0, 41),
        ];
        for (mac, vk, ev) in punct {
            assert_eq!(win(mac), Some((vk, false)), "{mac:#x}");
            assert_eq!(mac_to_evdev(mac), Some(ev), "{mac:#x}");
        }
        assert_eq!(win(0x0A), Some((0xE2, false))); // the ISO key beside Left Shift
        assert_eq!(mac_to_evdev(0x0A), Some(86));
    }

    #[test]
    fn modifier_keys_left_and_right_and_caps_lock() {
        assert_eq!(win(0x38), Some((0xA0, false)));
        assert_eq!(win(0x3C), Some((0xA1, false)));
        assert_eq!(win(0x3B), Some((0xA2, false)));
        assert_eq!(win(0x3E), Some((0xA3, true)));
        assert_eq!(win(0x3A), Some((0xA4, false)));
        assert_eq!(win(0x3D), Some((0xA5, true)));
        assert_eq!(win(0x37), Some((0x5B, true))); // Command is the left Windows key
        assert_eq!(win(0x36), Some((0x5C, true)));
        assert_eq!(win(0x39), Some((0x14, false)));
        assert_eq!(mac_to_evdev(0x38), Some(42));
        assert_eq!(mac_to_evdev(0x3C), Some(54));
        assert_eq!(mac_to_evdev(0x3B), Some(29));
        assert_eq!(mac_to_evdev(0x3E), Some(97));
        assert_eq!(mac_to_evdev(0x3A), Some(56));
        assert_eq!(mac_to_evdev(0x3D), Some(100));
        assert_eq!(mac_to_evdev(0x37), Some(125)); // the left Super key
        assert_eq!(mac_to_evdev(0x36), Some(126));
        assert_eq!(mac_to_evdev(0x39), Some(58));
    }

    #[test]
    fn the_modifier_flags_map_to_their_keys() {
        assert_eq!(modifier_to_windows(Modifier::Shift), mac_to_windows(0x38).unwrap());
        assert_eq!(modifier_to_windows(Modifier::Control), mac_to_windows(0x3B).unwrap());
        assert_eq!(modifier_to_windows(Modifier::Option), mac_to_windows(0x3A).unwrap());
        assert_eq!(modifier_to_windows(Modifier::Command), mac_to_windows(0x37).unwrap());
        assert_eq!(Some(modifier_to_evdev(Modifier::Shift)), mac_to_evdev(0x38));
        assert_eq!(Some(modifier_to_evdev(Modifier::Control)), mac_to_evdev(0x3B));
        assert_eq!(Some(modifier_to_evdev(Modifier::Option)), mac_to_evdev(0x3A));
        assert_eq!(Some(modifier_to_evdev(Modifier::Command)), mac_to_evdev(0x37));
    }

    #[test]
    fn the_keys_viewers_send_that_have_a_place_and_the_ones_that_do_not() {
        // The Help key is the PC Insert position; the viewers send this code for both Help and Insert.
        assert_eq!(win(0x72), Some((0x2D, true)));
        assert_eq!(mac_to_evdev(0x72), Some(110));
        assert_eq!(win(0x6E), Some((0x5D, true))); // the menu key
        assert_eq!(mac_to_evdev(0x6E), Some(127));
        assert_eq!(win(0x48), Some((0xAF, true)));
        assert_eq!(mac_to_evdev(0x4A), Some(113));
        // Fn, the JIS keys and anything else unknown are refused.
        for code in [0x3F, 0x5D, 0x5E, 0x66, 0x68, 0x7F, 0x80, 0xFF, 0x1234, 0xFFFF] {
            assert_eq!(mac_to_windows(code), None, "{code:#x}");
            assert_eq!(mac_to_evdev(code), None, "{code:#x}");
            assert_eq!(mac_to_x11_keycode(code), None, "{code:#x}");
        }
        // The JIS keypad comma has a Linux key only.
        assert_eq!(mac_to_windows(0x5F), None);
        assert_eq!(mac_to_evdev(0x5F), Some(121));
    }

    #[test]
    fn no_two_keys_share_a_target() {
        // The Mac treats none of these codes as the same key, so each target must be used once.
        let mut macs = HashSet::new();
        let mut wins: HashMap<WinKey, u16> = HashMap::new();
        let mut evs: HashMap<u16, u16> = HashMap::new();
        for key in KEYS {
            assert!(macs.insert(key.mac), "{} is listed twice", key.mac_name);
            if let Some(w) = mac_to_windows(key.mac) {
                if let Some(other) = wins.insert(w, key.mac) {
                    panic!("{} and {other:#x} both map to Windows {w:?}", key.mac_name);
                }
            }
            if let Some(e) = mac_to_evdev(key.mac) {
                if let Some(other) = evs.insert(e, key.mac) {
                    panic!("{} and {other:#x} both map to evdev {e}", key.mac_name);
                }
            }
        }
    }

    // The table's constants against the header of the machine the test runs on.

    /// `NAME VALUE` pairs from `#define NAME VALUE` lines (WinUser.h, input-event-codes.h) and `name = VALUE,` lines (Events.h).
    fn defines(text: &str) -> HashMap<String, u32> {
        let mut out = HashMap::new();
        for line in text.lines() {
            let line = line.trim();
            let (name, value) = if let Some(rest) = line.strip_prefix("#define") {
                let mut it = rest.split_whitespace();
                match (it.next(), it.next()) {
                    (Some(n), Some(v)) => (n, v),
                    _ => continue,
                }
            } else if let Some((n, v)) = line.split_once('=') {
                (n.trim(), v.trim().trim_end_matches(',').split_whitespace().next().unwrap_or(""))
            } else {
                continue;
            };
            let value = value.trim_end_matches(',');
            let parsed = match value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")) {
                Some(hex) => u32::from_str_radix(hex, 16).ok(),
                None => value.parse::<u32>().ok(),
            };
            if let Some(v) = parsed {
                out.insert(name.to_string(), v);
            }
        }
        out
    }

    fn header_text() -> Result<(String, &'static str), String> {
        #[cfg(target_os = "linux")]
        {
            let path = "/usr/include/linux/input-event-codes.h";
            return std::fs::read_to_string(path).map(|t| (t, "linux")).map_err(|e| format!("{path}: {e}"));
        }
        #[cfg(target_os = "windows")]
        {
            let base = std::path::Path::new(r"C:\Program Files (x86)\Windows Kits\10\Include");
            let versions = std::fs::read_dir(base).map_err(|e| format!("{}: {e}", base.display()))?;
            for v in versions.flatten() {
                let p = v.path().join("um").join("WinUser.h");
                if let Ok(t) = std::fs::read_to_string(&p) {
                    return Ok((t, "windows"));
                }
            }
            return Err(format!("no WinUser.h under {}", base.display()));
        }
        #[cfg(target_os = "macos")]
        {
            let out = std::process::Command::new("xcrun").arg("--show-sdk-path").output().map_err(|e| format!("xcrun: {e}"))?;
            let sdk = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let path = format!("{sdk}/System/Library/Frameworks/Carbon.framework/Versions/A/Frameworks/HIToolbox.framework/Versions/A/Headers/Events.h");
            return std::fs::read_to_string(&path).map(|t| (t, "macos")).map_err(|e| format!("{path}: {e}"));
        }
        #[allow(unreachable_code)]
        Err("no header known for this system".to_string())
    }

    #[test]
    fn the_table_matches_the_headers_of_this_machine() {
        if std::env::var("MOSS_KEYMAP_HEADERS").as_deref() != Ok("1") {
            eprintln!("skipped: MOSS_KEYMAP_HEADERS is not 1");
            return;
        }
        let (text, which) = header_text().unwrap_or_else(|why| panic!("MOSS_KEYMAP_HEADERS=1 but the header was not found: {why}"));
        let table = defines(&text);
        assert!(table.len() > 50, "the {which} header gave only {} names", table.len());
        let mut checked = 0;
        for key in KEYS {
            let (name, want) = match which {
                "linux" => (key.ev_name, u32::from(key.ev)),
                "windows" if key.win_name.starts_with("VK_") => (key.win_name, u32::from(key.win_vk)),
                "macos" => (key.mac_name, u32::from(key.mac)),
                _ => continue,
            };
            let got = table.get(name).unwrap_or_else(|| panic!("{name} is not in the {which} header"));
            assert_eq!(*got, want, "{name}");
            checked += 1;
        }
        assert!(checked > 40, "only {checked} names were checked");
        eprintln!("checked {checked} names against the {which} header");
    }
}
