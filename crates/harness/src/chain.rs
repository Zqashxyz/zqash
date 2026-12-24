//! One interface for LiteSVM and a real node (localnet, devnet) over JSON-RPC.
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use litesvm::LiteSVM;
use serde_json::{Value, json};
use solana_account::Account;
use solana_address::Address;
use solana_clock::Clock;
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::VersionedMessage;
use solana_message::v1::{Message, TransactionConfig};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

#[derive(Debug)]
pub struct Done {
    pub cu: u64,
    pub logs: Vec<String>,
    pub sig: String,
}
#[derive(Debug)]
pub struct Failed {
    /// Program error code (Custom).
    pub code: Option<u32>,
    pub cu: u64,
    pub logs: Vec<String>,
    pub text: String,
}
pub type Sent = Result<Done, Failed>;

pub trait Chain {
    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Sent;
    /// Independent transactions of one signer (chunk upload), all of them must pass.
    fn send_many(&mut self, txs: Vec<Vec<Instruction>>, signer: &Keypair) {
        for t in txs {
            self.send(&t, &[signer]).expect("chunk");
        }
    }
    fn fund(&mut self, lamports: u64) -> Keypair;
    fn rent(&mut self, len: usize) -> u64;
    fn balance(&mut self, a: &Address) -> u64;
    fn data(&mut self, a: &Address) -> Option<Vec<u8>>;
    fn genesis(&mut self) -> [u8; 32];
    fn now(&mut self) -> i64;
}
/// Proof bytes in one write transaction (tx v1, up to 4096 bytes).
pub const CHUNK: usize = 3800;

/// Transaction v1: 1.4M CU and the standard 32 KB heap.
fn build(ixs: &[Instruction], signers: &[&Keypair], hash: Hash, cu: u32) -> VersionedTransaction {
    let cfg = TransactionConfig::empty().with_compute_unit_limit(cu).with_loaded_accounts_data_size_limit(2 * 1024 * 1024);
    let m = Message::try_compile_with_config(&signers[0].pubkey(), ixs, hash, cfg).expect("compile");
    let tx = VersionedTransaction::try_new(VersionedMessage::V1(m), signers).expect("sign");
    assert!(wire(&tx).len() <= 4096, "tx {} bytes", wire(&tx).len());
    tx
}
fn wire(tx: &VersionedTransaction) -> Vec<u8> {
    let mut b = tx.message.serialize();
    for s in &tx.signatures {
        b.extend_from_slice(s.as_ref());
    }
    b
}
/// Transaction size on the wire.
pub fn tx_size(ixs: &[Instruction], signers: &[&Keypair]) -> usize {
    wire(&build(ixs, signers, Hash::default(), 1_400_000)).len()
}

pub struct Local {
    pub svm: LiteSVM,
}
impl Local {
    pub fn new(so: &str, id: Address) -> Self {
        let mut svm = LiteSVM::new().with_mainnet_features();
        svm.add_program_from_file(id, so).unwrap_or_else(|e| panic!("{so}: {e:?}"));
        Self { svm }
    }
    pub fn put(&mut self, a: Address, owner: Address, data: Vec<u8>) {
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm.set_account(a, Account { lamports, data, owner, executable: false, rent_epoch: u64::MAX }).unwrap();
    }
    pub fn warp(&mut self, seconds: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp += seconds;
        self.svm.set_sysvar(&c);
    }
}
fn custom(t: &str) -> Option<u32> {
    t.split("Custom(").nth(1)?.split(')').next()?.parse().ok()
}
impl Chain for Local {
    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Sent {
        let tx = build(ixs, signers, self.svm.latest_blockhash(), 1_400_000);
        let r = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        match r {
            Ok(m) => Ok(Done { cu: m.compute_units_consumed, logs: m.logs, sig: m.signature.to_string() }),
            Err(e) => {
                let text = format!("{:?}", e.err);
                Err(Failed { code: custom(&text), cu: e.meta.compute_units_consumed, logs: e.meta.logs, text })
            }
        }
    }
    fn fund(&mut self, lamports: u64) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), lamports).unwrap();
        k
    }
    fn rent(&mut self, len: usize) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(len)
    }
    fn balance(&mut self, a: &Address) -> u64 {
        self.svm.get_balance(a).unwrap_or(0)
    }
    fn data(&mut self, a: &Address) -> Option<Vec<u8>> {
        self.svm.get_account(a).filter(|a| a.lamports > 0).map(|a| a.data)
    }
    fn genesis(&mut self) -> [u8; 32] {
        [42; 32]
    }
    fn now(&mut self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
}

/// A real node. `payer` funds the wallets of the scenario.
pub struct Rpc {
    url: String,
    payer: Keypair,
    /// Pause between requests: public devnet answers 429 when rushed.
    pub pace: Duration,
}
impl Rpc {
    pub fn new(url: &str, payer: Keypair) -> Self {
        let pace = Duration::from_millis(if url.contains("127.0.0.1") { 0 } else { 150 });
        Self { url: url.to_string(), payer, pace }
    }
    pub fn payer(&self) -> Keypair {
        self.payer.insecure_clone()
    }
    pub fn call(&self, method: &str, params: Value) -> Result<Value, Value> {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let mut wait = Duration::from_millis(500);
        for _ in 0..12 {
            std::thread::sleep(self.pace);
            if let Ok(mut r) = ureq::post(&self.url).send_json(&body) {
                if let Ok(v) = r.body_mut().read_json::<Value>() {
                    return if v["error"].is_null() { Ok(v["result"].clone()) } else { Err(v["error"].clone()) };
                }
            }
            std::thread::sleep(wait);
            wait = (wait * 2).min(Duration::from_secs(8));
        }
        // We do not print the node address: it may contain a key.
        Err(json!({"message": format!("{method}: the node does not answer")}))
    }
    fn hash(&self) -> Hash {
        let v = self.call("getLatestBlockhash", json!([{"commitment": "confirmed"}])).expect("blockhash");
        let b: [u8; 32] = bs58::decode(v["value"]["blockhash"].as_str().unwrap()).into_vec().unwrap().try_into().unwrap();
        Hash::new_from_array(b)
    }
    fn submit(&self, tx: &VersionedTransaction) {
        // No preflight: failed transactions also land in a block, so a rejection is visible on chain.
        let _ = self.call("sendTransaction", json!([STANDARD.encode(wire(tx)), {"encoding": "base64", "skipPreflight": true, "maxRetries": 5}]));
    }
    fn landed(&self, sigs: &[String]) -> Vec<bool> {
        let v = self.call("getSignatureStatuses", json!([sigs])).unwrap_or(Value::Null);
        (0..sigs.len()).map(|i| v["value"][i]["confirmationStatus"].as_str().is_some_and(|s| s != "processed")).collect()
    }
    /// Sends a batch until all of it is confirmed. Resending the same signature does not execute twice.
    fn confirm(&self, txs: &[VersionedTransaction]) -> Vec<String> {
        let sigs: Vec<String> = txs.iter().map(|t| t.signatures[0].to_string()).collect();
        for _ in 0..40 {
            let ok = self.landed(&sigs);
            if ok.iter().all(|x| *x) {
                return sigs;
            }
            for (t, _) in txs.iter().zip(&ok).filter(|(_, ok)| !**ok) {
                self.submit(t);
            }
            std::thread::sleep(Duration::from_millis(1200));
        }
        panic!("not confirmed: {sigs:?}");
    }
    fn outcome(&self, sig: String) -> Sent {
        let v = (0..60)
            .find_map(|_| {
                let v = self.call("getTransaction", json!([sig, {"encoding": "json", "commitment": "confirmed", "maxSupportedTransactionVersion": 1}])).unwrap_or(Value::Null);
                if v.is_null() {
                    std::thread::sleep(Duration::from_millis(500));
                }
                (!v.is_null()).then_some(v)
            })
            .expect("getTransaction");
        let m = &v["meta"];
        let cu = m["computeUnitsConsumed"].as_u64().unwrap_or(0);
        let logs: Vec<String> = m["logMessages"].as_array().map(|a| a.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default();
        if m["err"].is_null() {
            Ok(Done { cu, logs, sig })
        } else {
            let code = m["err"]["InstructionError"][1]["Custom"].as_u64().map(|x| x as u32);
            Err(Failed { code, cu, logs, text: format!("{} tx {sig}", m["err"]) })
        }
    }
}
impl Chain for Rpc {
    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Sent {
        let tx = build(ixs, signers, self.hash(), 1_400_000);
        let sig = self.confirm(&[tx]).remove(0);
        self.outcome(sig)
    }
    fn send_many(&mut self, txs: Vec<Vec<Instruction>>, signer: &Keypair) {
        let h = self.hash();
        let txs: Vec<_> = txs.iter().map(|t| build(t, &[signer], h, 20_000)).collect();
        for s in self.confirm(&txs) {
            self.outcome(s).expect("chunk");
        }
    }
    fn fund(&mut self, lamports: u64) -> Keypair {
        let k = Keypair::new();
        let p = self.payer();
        self.send(&[crate::client::transfer(p.pubkey(), k.pubkey(), lamports)], &[&p]).expect("fund");
        k
    }
    fn rent(&mut self, len: usize) -> u64 {
        self.call("getMinimumBalanceForRentExemption", json!([len])).unwrap().as_u64().unwrap()
    }
    fn balance(&mut self, a: &Address) -> u64 {
        self.call("getBalance", json!([a.to_string(), {"commitment": "confirmed"}])).unwrap()["value"].as_u64().unwrap()
    }
    fn data(&mut self, a: &Address) -> Option<Vec<u8>> {
        let v = self.call("getAccountInfo", json!([a.to_string(), {"commitment": "confirmed", "encoding": "base64"}])).unwrap();
        STANDARD.decode(v["value"]["data"][0].as_str()?).ok()
    }
    fn genesis(&mut self) -> [u8; 32] {
        let v = self.call("getGenesisHash", json!([])).unwrap();
        bs58::decode(v.as_str().unwrap()).into_vec().unwrap().try_into().unwrap()
    }
    fn now(&mut self) -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
    }
}
