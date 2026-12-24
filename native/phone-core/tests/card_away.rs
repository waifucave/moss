//! A card of another environment that can't be reached now says so in `away`, beside what the card says: it is the same card, with its own hash.
use moss_phone_core::cards;
use serde_json::json;

#[test]
fn a_card_that_says_its_environment_is_away_is_the_same_card() {
    let mut card = json!({ "id": "card_1", "kind": "tool", "computer": "Laptop", "origin": "agent", "issuedAt": 1, "expiresAt": null,
        "fields": { "title": { "type": "text", "text": "Delete a folder?" } }, "options": [{ "id": "deny", "kind": "deny", "label": "Deny" }] });
    let hash = cards::card_hash(&card).unwrap();
    card["hash"] = json!(hash);
    card["away"] = json!("Laptop");
    assert_eq!(cards::verify_card(&card).unwrap(), hash);
    card["fields"]["title"]["text"] = json!("Read a folder?");
    assert!(cards::verify_card(&card).is_err(), "other words are another card");
}
