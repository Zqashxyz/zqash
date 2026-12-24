//! Uploads a .so into a loader buffer in batches with pauses (public devnet cannot take the burst from the CLI).
//!   upload_program <rpc-url> <payer.json> <buffer.json> <program.so>
//! Then: solana program deploy --buffer <address> --program-id <key>. A second run writes only what is missing.
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_harness::chain::{Chain, Rpc};
use zqash_harness::client::{create, r, rs, w};

const LOADER: Address = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
const HEAD: usize = 37;
/// The loader parses at most 1232 bytes of data even in tx v1.
const CHUNK: usize = 1200;

fn key(p: &str) -> Keypair {
    let v: Vec<u8> = serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap();
    Keypair::try_from(&v[..]).unwrap()
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (payer, buf, so) = (key(&a[2]), key(&a[3]), std::fs::read(&a[4]).unwrap());
    let (me, b) = (payer.pubkey(), buf.pubkey());
    let mut l = Rpc::new(&a[1], payer.insecure_clone());
    if l.data(&b).is_none() {
        let space = HEAD + so.len();
        let rent = l.rent(space);
        let init = Instruction { program_id: LOADER, accounts: vec![w(b), r(me)], data: 0u32.to_le_bytes().to_vec() };
        l.send(&[create(me, b, rent, space as u64, LOADER), init], &[&payer, &buf]).expect("buffer");
    }
    let have = l.data(&b).expect("buffer data");
    assert_eq!(have.len(), HEAD + so.len(), "buffer of another size: close it");
    let txs: Vec<_> = so
        .chunks(CHUNK)
        .enumerate()
        .filter(|(i, c)| have[HEAD + i * CHUNK..][..c.len()] != **c)
        .map(|(i, c)| {
            let data = [&1u32.to_le_bytes()[..], &((i * CHUNK) as u32).to_le_bytes(), &(c.len() as u64).to_le_bytes(), c].concat();
            vec![Instruction { program_id: LOADER, accounts: vec![w(b), rs(me)], data }]
        })
        .collect();
    println!("buffer {b}: {} chunks to write", txs.len());
    for part in txs.chunks(8) {
        l.send_many(part.to_vec(), &payer);
    }
    assert!(l.data(&b).unwrap()[HEAD..] == so[..], "buffer differs from the file");
    println!("buffer equals the file, {} bytes", so.len());
}
