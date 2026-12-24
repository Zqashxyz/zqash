pub mod chain;
pub mod client;

/// A finished program build: deploy (sets 1 and 2), set3 (1, 2, 3), mainnet (3 only), bench, profile.
pub fn so(build: &str) -> String {
    let base = concat!(env!("CARGO_MANIFEST_DIR"), "/../../program/target");
    match build {
        "deploy" | "set3" | "mainnet" => format!("{base}/{build}/zqash.so"),
        _ => format!("{base}/bench/{build}/zqash.so"),
    }
}
