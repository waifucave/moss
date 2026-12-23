//! The person's own order of their bots (`bot.order`, `bot.setOrder`, `bot_order_changed`), and an engine without it.

use std::sync::{Arc, Mutex};

use moss_phone_core::{
    engine::{self, BotOrder, Caller},
    CoreError,
};
use serde_json::{json, Value};

/// Remembers every call; answers `reply`, or -32601 when there is none (an engine without the method).
#[derive(Clone, Default)]
struct Mock {
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    reply: Option<Value>,
}

impl Caller for Mock {
    fn call_json(&self, method: &str, params: Value) -> impl std::future::Future<Output = Result<Value, CoreError>> + Send {
        self.calls.lock().unwrap().push((method.to_string(), params));
        let r = self.reply.clone();
        async move { r.ok_or(CoreError::Rpc { code: -32601, computers_words: "method not found".into(), data_json: None }) }
    }
}

fn order(pinned: &[&str], others: Option<&[&str]>) -> BotOrder {
    let own = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    BotOrder { pinned: own(pinned), others: others.map(own) }
}

#[tokio::test]
async fn the_order_is_read_and_kept_whole() {
    let c = Mock { reply: Some(json!({ "order": { "pinned": ["alpha"], "others": ["nova", 7, "../x", "juniper"] } })), ..Default::default() };
    assert_eq!(engine::read_bot_order(&c).await.unwrap(), Some(order(&["alpha"], Some(&["nova", "juniper"]))));
    engine::set_bot_order(&c, order(&["alpha"], Some(&["nova"]))).await.unwrap();
    // Nobody moved yet: the others are left out, not sent as none.
    engine::set_bot_order(&c, order(&["nova"], None)).await.unwrap();
    assert_eq!(
        *c.calls.lock().unwrap(),
        [
            ("bot.order".to_string(), json!({})),
            ("bot.setOrder".to_string(), json!({ "order": { "pinned": ["alpha"], "others": ["nova"] } })),
            ("bot.setOrder".to_string(), json!({ "order": { "pinned": ["nova"] } })),
        ]
    );
}

#[tokio::test]
async fn an_engine_without_it_leaves_the_order_to_the_phone() {
    let c = Mock::default();
    assert_eq!(engine::read_bot_order(&c).await.unwrap(), None);
    assert_eq!(engine::set_bot_order(&c, order(&["alpha"], None)).await.unwrap(), None);
}

#[test]
fn a_change_decodes() {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/protocol/generated/moss/fixtures/bot_order_changed.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    assert_eq!(engine::bot_order(&v["order"]), Some(order(&["alpha"], Some(&["nova", "juniper"]))));
    assert_eq!(engine::bot_order(&json!({ "others": [] })), None);
}
