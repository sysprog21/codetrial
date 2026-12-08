use super::value;
use serde_json::{Value, json};

/// Every kind of JSON value reads as serde_json reads it; a repeated key in
/// any object, nested ones included, is refused.
#[test]
fn values_read_as_serde_reads_them_and_repeated_keys_are_refused() {
    let text = r#"{"n":-1,"u":2,"f":1.5,"s":"plain","e":"a\nb","t":true,"z":null,"a":[{"k":0}]}"#;
    let read = value(text.as_bytes()).unwrap();
    assert_eq!(read, serde_json::from_str::<Value>(text).unwrap());
    assert_eq!(read["n"], json!(-1));
    assert_eq!(read["f"], json!(1.5));
    assert_eq!(read["e"], json!("a\nb"));
    assert!(value(br#"{"k":1,"k":2}"#).is_err());
    assert!(value(br#"[{"k":1,"k":2}]"#).is_err());
}
