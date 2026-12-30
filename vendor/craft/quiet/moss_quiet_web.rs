//! The two words between an editor and the panel around it (vendor/craft/README.md): the panel asks with an
//! `<app>:quiet` event on the canvas, and reads what shows from the canvas's `data-quiet`.
#![allow(dead_code)]

use std::cell::{Cell, RefCell};

use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast as _, JsValue};

/// The longest ask taken from the page.
const MAX_ASK: usize = 120;

thread_local! {
    static CANVAS: RefCell<Option<web_sys::HtmlCanvasElement>> = const { RefCell::new(None) };
    static WANTS: Cell<u32> = const { Cell::new(0) };
    static SAID: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn connect(app: &str, canvas: &web_sys::HtmlCanvasElement, ask: impl Fn(String) + 'static) {
    // These panels supply their own static labels. The host can declare its
    // language on the canvas. Otherwise follow the page's browser locale.
    if matches!(app, "filmcraft" | "deckcraft" | "lightcraft") {
        let locale = canvas.get_attribute("lang").or_else(|| {
            let navigator = js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("navigator")).ok()?;
            js_sys::Reflect::get(&navigator, &JsValue::from_str("language")).ok()?.as_string()
        });
        if locale.as_deref().and_then(|l| l.split('-').next()).is_some_and(|l| l.eq_ignore_ascii_case("ja")) {
            ask("locale:ja".to_string());
        }
    }
    let heard = Closure::<dyn Fn(JsValue)>::new(move |event: JsValue| {
        let what = js_sys::Reflect::get(&event, &JsValue::from_str("detail")).ok().and_then(|d| d.as_string());
        if let Some(what) = what.filter(|w| w.len() <= MAX_ASK) {
            ask(what);
        }
    });
    if canvas.add_event_listener_with_callback(&format!("{app}:quiet"), heard.as_ref().unchecked_ref()).is_ok() {
        heard.forget();
    }
    CANVAS.with_borrow_mut(|c| *c = Some(canvas.clone()));
}

/// MOSS's colours for an editor without a theme of its own: `heard` gets whether they are the dark ones and a way to
/// look one up, with every `<app>:theme` the panel sends.
pub fn colours(app: &str, canvas: &web_sys::HtmlCanvasElement, heard: impl Fn(bool, &dyn Fn(&str) -> Option<egui::Color32>) + 'static) {
    let get = |of: &JsValue, key: &str| js_sys::Reflect::get(of, &JsValue::from_str(key)).ok();
    let listen = Closure::<dyn Fn(JsValue)>::new(move |event: JsValue| {
        let Some(detail) = get(&event, "detail") else { return };
        let dark = get(&detail, "appearance").and_then(|a| a.as_string()).as_deref() == Some("dark");
        let theme = get(&detail, "theme").and_then(|t| t.as_string()).filter(|t| t.len() <= 65_536).and_then(|t| js_sys::JSON::parse(&t).ok());
        let Some(pins) = theme.and_then(|t| get(&t, if dark { "dark" } else { "light" })) else { return };
        heard(dark, &|name| {
            let hex = get(&pins, name)?.as_string()?;
            let n = u32::from_str_radix(hex.strip_prefix('#').filter(|h| h.len() == 6)?, 16).ok()?;
            let [_, r, g, b] = n.to_be_bytes();
            Some(egui::Color32::from_rgb(r, g, b))
        });
    });
    if canvas.add_event_listener_with_callback(&format!("{app}:theme"), listen.as_ref().unchecked_ref()).is_ok() {
        listen.forget();
    }
}

/// MOSS's theme for an editor that reads such files itself: `heard` gets its text and whether it is the dark one, with
/// every `<app>:theme` the panel sends.
pub fn theme(app: &str, canvas: &web_sys::HtmlCanvasElement, heard: impl Fn(&str, bool) + 'static) {
    let get = |of: &JsValue, key: &str| js_sys::Reflect::get(of, &JsValue::from_str(key)).ok();
    let listen = Closure::<dyn Fn(JsValue)>::new(move |event: JsValue| {
        let Some(detail) = get(&event, "detail") else { return };
        let dark = get(&detail, "appearance").and_then(|a| a.as_string()).as_deref() == Some("dark");
        if let Some(theme) = get(&detail, "theme").and_then(|t| t.as_string()).filter(|t| t.len() <= 65_536) {
            heard(&theme, dark);
        }
    });
    if canvas.add_event_listener_with_callback(&format!("{app}:theme"), listen.as_ref().unchecked_ref()).is_ok() {
        listen.forget();
    }
}

/// What the editor wants of the panel, in the canvas's `data-quiet-wants`: a count, so the same thing can be asked again.
pub fn want(what: &str) {
    let n = WANTS.get().wrapping_add(1);
    WANTS.set(n);
    CANVAS.with_borrow(|c| {
        if let Some(canvas) = c {
            let _ = canvas.set_attribute("data-quiet-wants", &format!("{n}:{what}"));
        }
    });
}

pub fn tell(state: &str) {
    if state.is_empty() || SAID.with_borrow(|s| s == state) {
        return;
    }
    CANVAS.with_borrow(|c| {
        if let Some(canvas) = c
            && canvas.set_attribute("data-quiet", state).is_ok()
        {
            SAID.with_borrow_mut(|s| *s = state.to_string());
        }
    });
}
