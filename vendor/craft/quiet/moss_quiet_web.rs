//! The two words between an editor and the panel around it (vendor/craft/README.md): the panel asks with an
//! `<app>:quiet` event on the canvas, and reads what shows from the canvas's `data-quiet`.
use std::cell::RefCell;

use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast as _, JsValue};

/// The longest ask taken from the page.
const MAX_ASK: usize = 120;

thread_local! {
    static CANVAS: RefCell<Option<web_sys::HtmlCanvasElement>> = const { RefCell::new(None) };
    static SAID: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn connect(app: &str, canvas: &web_sys::HtmlCanvasElement, ask: impl Fn(String) + 'static) {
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
