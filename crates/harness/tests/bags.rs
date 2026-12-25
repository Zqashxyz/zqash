//! Bags in LiteSVM (mainnet features, the real Token-2022): honest paths and attacks.
//! Builds: scripts/build-program.sh, scripts/build-program.sh mainnet.
mod coin;
use coin::*;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use zqash_core::note::to_bytes;
use zqash_harness::chain::Chain;

fn honest(build: &str, set: u8) {
    let mut e = env(build, set);
    let user = e.user.insecure_clone();
    for (i, (name, token, data)) in [("pump.fun, Token-2022", TOKEN_2022, mint22(PUMP)), ("SPL Token", TOKEN, mint_account(1 << 60, 6)), ("Token-2022 without extensions", TOKEN_2022, mint22(&[]))].into_iter().enumerate() {
        let c = e.coin(token, data);
        assert_eq!(c.number, 256 + i as u32, "numbers go one by one");
        let n = Note::new(c.number, 500 * COIN);
        let (sol, vault) = (e.l.balance(&user.pubkey()), e.l.balance(&e.p.vault(SOL)));
        let d = e.l.send(&[deposit_ix(&e.p, user.pubkey(), &c, &n)], &[&user]).unwrap();
        assert_eq!(e.l.balance(&user.pubkey()), sol - FEE as u64 - 5000, "a flat fee in SOL");
        assert_eq!(e.l.balance(&e.p.vault(SOL)), vault + FEE as u64);
        let n = n.at(e.p.track(n.cm(), [0; 8]));
        let ev = event(&d.logs, 6);
        assert_eq!((ev[36..44].to_vec(), ev[84..88].to_vec(), ev[136..168].to_vec()), ((n.index as u64).to_le_bytes().to_vec(), c.number.to_le_bytes().to_vec(), to_bytes(&n.cm()).to_vec()));
        assert_eq!((e.total(&c), e.held(&c)), (500 * COIN, 500 * COIN));
        println!("{name}: deposit {} CU", d.cu);

        // A hidden transfer through the old instruction: the coin is not visible at all.
        let m = e.hide(&c, 100 * COIN);
        let one = Note::new(c.number, 600 * COIN);
        let mut s = e.p.spend(&[n, m], &[one], 0, 0, 0, 0, SYS, e.relayer.pubkey());
        s.params = set;
        let at = e.p.notes.next;
        let y = e.relayer.insecure_clone();
        let d = e.p.transact(&mut e.l, &y, &s, SYS).unwrap();
        assert_eq!(event(&d.logs, 2)[85], 0, "the coin is hidden");
        let one = one.at(at);

        // Taken out in two parts, with a fee in the coin and without.
        let s = e.out(&c, one, 400 * COIN, 7);
        let at = e.p.notes.next;
        let d = e.go(&c, &s).unwrap();
        println!("{name}: take out {} CU", d.cu);
        assert_eq!(token_amount(&mut e.l, &s.recipient), 400 * COIN);
        assert_eq!(token_amount(&mut e.l, &c.relayer), 7);
        let ev = event(&d.logs, 7);
        assert_eq!((ev[84], ev[85..89].to_vec(), ev[89..97].to_vec()), (1, c.number.to_le_bytes().to_vec(), (400 * COIN).to_le_bytes().to_vec()));
        let rest = s.witness.outputs[0];
        let left = Note { sk: [0; 8], rho: [0; 8], asset: c.number, amount: rest.amount, index: at };
        assert_eq!(left.amount, 200 * COIN - 7);
        assert_eq!((e.total(&c), e.held(&c)), (left.amount, left.amount));
        e.check_tree();
    }
}
#[test]
fn honest_paths() {
    honest("deploy", 1);
}
#[test]
fn honest_paths_mainnet_build() {
    honest("mainnet", 3);
}

/// The heaviest real transaction: set 3, Token-2022, the token account of the recipient is created in it, both nullifiers and the change are funded by a stranger.
#[test]
fn fits_into_a_transaction() {
    let mut e = env("mainnet", 3);
    let c = e.pump();
    let y = e.relayer.insecure_clone();
    let mut most = 0;
    for _ in 0..runs(16) {
        let n = e.hide(&c, 500 * COIN);
        let owner = Keypair::new().pubkey();
        let to = Address::find_program_address(&[owner.as_ref(), TOKEN_2022.as_ref(), c.mint.as_ref()], &ATA).0;
        let mut s = e.p.spend(&[n], &[Note::new(c.number, 100 * COIN)], 1, c.number, 400 * COIN, 0, to, y.pubkey());
        s.params = 3;
        for nf in s.nf {
            let a = e.p.nf_address(&nf).0;
            e.l.send(&[transfer(y.pubkey(), a, 1)], &[&y]).err();
            e.l.send(&[transfer(y.pubkey(), a, 1_000_000)], &[&y]).unwrap();
        }
        let ata = Instruction { program_id: ATA, accounts: vec![ws(y.pubkey()), w(to), r(owner), r(c.mint), r(SYS), r(TOKEN_2022)], data: vec![1] };
        let buf = upload(&mut e.l, e.p.id, &y, &s.prove());
        let d = e.l.send(&[ata, spend_ix(&e.p, &s, &c, buf)], &[&y]).unwrap();
        e.p.track(s.cm[0], s.cm[1]);
        assert_eq!(token_amount(&mut e.l, &to), 400 * COIN);
        most = most.max(d.cu);
        if runs(16) > 16 {
            println!("cu {}", d.cu);
        }
    }
    println!("take out to a new wallet, set 3, {} runs: up to {most} CU of 1400000", runs(16));
    assert!(most < 1_400_000);
}

#[test]
fn only_plain_coins() {
    let mut e = env("deploy", 1);
    let user = e.user.insecure_clone();
    let try_add = |e: &mut Env, token: Address, data: Vec<u8>| {
        let m = e.mint(token, data);
        e.l.send(&[add_ix(&e.p, m, token, user.pubkey())], &[&user])
    };
    for (name, kind, len) in [
        ("TransferFeeConfig", 1, 108), ("TransferFeeAmount", 2, 8), ("MintCloseAuthority", 3, 32), ("ConfidentialTransfer", 4, 65), ("DefaultAccountState", 6, 1), ("ImmutableOwner", 7, 0),
        ("MemoTransfer", 8, 1), ("NonTransferable", 9, 0), ("InterestBearing", 10, 52), ("CpiGuard", 11, 1), ("PermanentDelegate", 12, 32), ("TransferHook", 14, 64), ("ConfidentialFee", 16, 129),
        ("ConfidentialMintBurn", 24, 196), ("ScaledUiAmount", 25, 56), ("Pausable", 26, 33), ("something new", 28, 8), ("something new", 60_000, 8),
    ] {
        // Alone, and hidden behind the allowed ones.
        assert_eq!(code(try_add(&mut e, TOKEN_2022, mint22(&[(kind, len)]))), Some(110), "{name}");
        assert_eq!(code(try_add(&mut e, TOKEN_2022, mint22(&[PUMP[0], PUMP[1], (kind, len)]))), Some(110), "{name} behind the metadata");
        println!("rejected [{name}]");
    }
    let with = |at: usize, v: u8| {
        let mut d = mint22(PUMP);
        d[at] = v;
        d
    };
    assert_eq!(code(try_add(&mut e, TOKEN_2022, with(0, 1))), Some(110), "somebody can print it");
    assert_eq!(code(try_add(&mut e, TOKEN_2022, with(46, 1))), Some(110), "somebody can freeze it");
    assert_eq!(code(try_add(&mut e, TOKEN_2022, with(45, 0))), Some(110), "not initialized");
    assert_eq!(code(try_add(&mut e, TOKEN_2022, with(165, 2))), Some(110), "a token account, not a mint");
    assert_eq!(code(try_add(&mut e, TOKEN_2022, with(168, 255))), Some(110), "an extension longer than the account");
    let mut d = mint_account(1, 6);
    d[46] = 1;
    assert_eq!(code(try_add(&mut e, TOKEN, d)), Some(110), "SPL Token with a freeze authority");
    assert_eq!(code(try_add(&mut e, SYS, mint_account(1, 6))), Some(110), "not a token program");
    assert_eq!(code(try_add(&mut e, TOKEN, token_account(&SYS, &SYS, 1))), Some(110));
    // Wrapped SOL would go past the cap of SOL.
    for (m, t) in [("So11111111111111111111111111111111111111112", TOKEN), ("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP", TOKEN_2022)] {
        let m = Address::from_str_const(m);
        e.l.put(m, t, mint_account(0, 6));
        assert_eq!(code(e.l.send(&[add_ix(&e.p, m, t, user.pubkey())], &[&user])), Some(110), "wrapped SOL");
    }
    // The instruction names the decimals and the token program: a lie does not pass.
    let m = e.mint(TOKEN_2022, mint22(PUMP));
    let mut x = add_ix(&e.p, m, TOKEN_2022, user.pubkey());
    x.data[1] = 9;
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(110), "wrong decimals");
    let mut x = add_ix(&e.p, m, TOKEN, user.pubkey());
    x.accounts.push(r(TOKEN_2022));
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(110), "wrong token program");
    // A coin of the main list, and the same coin twice.
    let zec = e.mint(TOKEN, mint_account(1, 8));
    let admin = e.admin.insecure_clone();
    e.p.add_asset(&mut e.l, &admin, zec, 1).unwrap();
    assert_eq!(code(e.l.send(&[add_ix(&e.p, zec, TOKEN, user.pubkey())], &[&user])), Some(111));
    let c = e.pump();
    assert_eq!(c.number, 256, "rejected ones take no number");
    assert_eq!(code(e.l.send(&[add_ix(&e.p, c.mint, TOKEN_2022, user.pubkey())], &[&user])), Some(111));

    // The coin turned bad after it was added: no new deposits, but the money inside is not locked.
    let n = e.hide(&c, 5 * COIN);
    let old = e.l.data(&c.mint).unwrap();
    e.l.put(c.mint, TOKEN_2022, mint22(&[PUMP[0], PUMP[1], (3, 32)]));
    let x = deposit_ix(&e.p, user.pubkey(), &c, &Note::new(c.number, COIN));
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(110));
    let s = e.out(&c, n, 2 * COIN, 0);
    e.go(&c, &s).expect("the exit does not look at the coin");
    e.l.put(c.mint, TOKEN_2022, old);
}

/// Every public field with a foreign value, a flipped bit, a replay, printing.
#[test]
fn forged_and_repeated() {
    let mut e = env("deploy", 1);
    let c = e.pump();
    let n = e.hide(&c, 500 * COIN);
    e.hide(&c, 900 * COIN);
    let y = e.relayer.insecure_clone();
    let s = e.out(&c, n, 200 * COIN, 5);
    let proof = s.prove();
    let buf = upload(&mut e.l, e.p.id, &y, &proof);
    let ok = [3, 5];
    let thief = e.l.fund(10 * GOLD);
    let foreign = e.account(&c.mint, c.token, &thief.pubkey(), 0);
    let changes: [(&str, &dyn Fn(&mut Spend), &[u32]); 12] = [
        ("wrong recipient", &|s| s.recipient = foreign, &ok),
        ("larger amount", &|s| s.amount += 1, &ok),
        ("larger fee", &|s| (s.amount, s.fee) = (s.amount - 9, s.fee + 9), &ok),
        ("amount plus fee over 2^64", &|s| (s.amount, s.fee) = (u64::MAX, 2), &[109]),
        ("zero amount", &|s| (s.amount, s.fee) = (0, s.amount + s.fee), &[109]),
        ("another root", &|s| s.seq -= 1, &ok),
        ("another nullifier", &|s| s.nf[0][0] ^= 1, &ok),
        ("equal nullifiers", &|s| s.nf[1] = s.nf[0], &[113]),
        ("swapped output", &|s| s.cm[0] = Note::new(c.number, 1 << 40).cm(), &ok),
        ("swapped ciphertext", &|s| s.cts[3] ^= 1, &ok),
        ("another action", &|s| s.action = 2, &[109]),
        ("another set", &|s| s.params = 3, &[112]),
    ];
    for (name, f, want) in changes {
        let mut x = s.clone();
        f(&mut x);
        let got = code(e.l.send(&[spend_ix(&e.p, &x, &c, buf)], &[&y]));
        println!("rejected [{name}]: code {got:?}");
        assert!(got.is_some_and(|g| want.contains(&g)), "{name}: {got:?}");
    }
    // Somebody else sends a copy of the proof.
    let copy = upload(&mut e.l, e.p.id, &thief, &proof);
    let mut x = s.clone();
    x.relayer = thief.pubkey();
    assert!(ok.contains(&code(e.l.send(&[spend_ix(&e.p, &x, &c, copy)], &[&thief])).unwrap()));
    for at in [5, 100, proof.len() / 2, proof.len() - 1] {
        e.l.send(&[write_ix(e.p.id, buf, y.pubkey(), at, &[proof[at] ^ 1])], &[&y]).unwrap();
        let got = code(e.l.send(&[spend_ix(&e.p, &s, &c, buf)], &[&y]));
        assert!(got.is_some_and(|g| (1..=12).contains(&g)), "flipped bit at {at}: {got:?}");
        e.l.send(&[write_ix(e.p.id, buf, y.pubkey(), at, &[proof[at]])], &[&y]).unwrap();
    }
    // The honest one passes after all of it, a replay does not.
    e.l.send(&[spend_ix(&e.p, &s, &c, buf)], &[&y]).expect("honest");
    e.p.track(s.cm[0], s.cm[1]);
    let b = upload(&mut e.l, e.p.id, &y, &proof);
    assert_eq!(code(e.l.send(&[spend_ix(&e.p, &s, &c, b)], &[&y])), Some(102), "replay");
    let again = e.out(&c, n, COIN, 0);
    assert_eq!(code(e.go(&c, &again)), Some(102), "a new proof for a spent note");

    // Printing: the cheater builds the proof with the right context.
    let m = e.hide(&c, COIN);
    let mut s = e.out(&c, m, COIN, 0);
    s.amount = 800 * COIN;
    assert_eq!(code(e.go(&c, &s)), Some(5), "take out more than was hidden");
    let mut s = e.p.spend(&[m], &[Note::new(c.number, 800 * COIN)], 0, 0, 0, 0, SYS, y.pubkey());
    s.cts[0] = 1;
    assert_eq!(code(e.p.transact(&mut e.l, &y, &s, SYS)), Some(5), "print a note");
    e.check_tree();
}

/// A worthless coin passed off as a real one, in every way there is.
#[test]
fn one_coin_as_another() {
    let mut e = env("deploy", 1);
    let (real, junk) = (e.pump(), e.pump());
    let user = e.user.insecure_clone();
    let y = e.relayer.insecure_clone();
    e.hide(&real, 900 * COIN);
    let n = e.hide(&junk, 900 * COIN);

    // Deposit: a note of the real coin paid with junk.
    let good = deposit_ix(&e.p, user.pubkey(), &real, &Note::new(real.number, COIN));
    let swap = |i: usize, a: Address| {
        let mut x = good.clone();
        x.accounts[i].pubkey = a;
        x
    };
    assert!(e.l.send(&[swap(5, junk.mine)], &[&user]).is_err(), "junk from the wallet");
    assert_eq!(code(e.l.send(&[swap(6, junk.mint)], &[&user])), Some(110), "junk mint");
    assert_eq!(code(e.l.send(&[swap(4, vault_of(&e.p, &junk.mint))], &[&user])), Some(100), "junk vault");
    assert_eq!(code(e.l.send(&[swap(3, bag_of(&e.p, &junk.mint))], &[&user])), Some(110), "junk record");
    let mut x = swap(5, junk.mine);
    x.accounts[6].pubkey = junk.mint;
    x.accounts[4].pubkey = vault_of(&e.p, &junk.mint);
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(110), "everything is junk but the record");
    let mine = e.account(&real.mint, TOKEN_2022, &user.pubkey(), 1 << 40);
    assert_eq!(code(e.l.send(&[swap(4, mine)], &[&user])), Some(100), "own account instead of the vault");
    assert_eq!(code(e.l.send(&[swap(7, user.pubkey())], &[&user])), Some(100), "the fee to oneself");
    let mut x = good.clone();
    x.accounts[2].is_signer = false;
    assert_eq!(code(e.l.send(&[x], &[&y])), Some(105), "no signature of the wallet");
    // A record made by hand: right bytes, wrong owner.
    let bytes = e.l.data(&bag_of(&e.p, &real.mint)).unwrap();
    let fake = Keypair::new().pubkey();
    e.l.put(fake, thief_program(), bytes.clone());
    assert_eq!(code(e.l.send(&[swap(3, fake)], &[&user])), Some(100), "a record of another program");
    // The same coin in another pool of the same program.
    let c2 = Config { pool_id: 7, ..Default::default() };
    let (p2, _) = Pool::create(&mut e.l, e.p.id, &user, &c2).unwrap();
    e.l.send(&[configure_ix(&p2, user.pubkey(), 1, 0), add_ix(&p2, real.mint, real.token, user.pubkey())], &[&user]).unwrap();
    assert_eq!(code(e.l.send(&[swap(3, bag_of(&p2, &real.mint))], &[&user])), Some(100), "a record of another pool");
    // Junk added under the address of the real coin.
    let mut x = add_ix(&e.p, junk.mint, junk.token, user.pubkey());
    x.accounts[1].pubkey = bag_of(&e.p, &real.mint);
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(111));
    let next = e.mint(TOKEN_2022, mint22(PUMP));
    let other = e.mint(TOKEN_2022, mint22(PUMP));
    let mut x = add_ix(&e.p, next, TOKEN_2022, user.pubkey());
    x.accounts[1].pubkey = bag_of(&e.p, &other);
    assert_eq!(code(e.l.send(&[x], &[&user])), Some(100), "a record at a foreign address");

    // Exit: a junk note, the real coin is taken.
    let to = e.account(&real.mint, real.token, &user.pubkey(), 0);
    let mut s = e.p.spend(&[n], &[], 1, real.number, 900 * COIN, 0, to, y.pubkey());
    assert_eq!(code(e.go(&real, &s)), Some(5), "a proof of junk with the number of the real coin");
    s.asset = junk.number;
    let buf = upload(&mut e.l, e.p.id, &y, &s.prove());
    assert_eq!(code(e.l.send(&[spend_ix(&e.p, &s, &real, buf)], &[&y])), Some(110), "accounts of the real coin");
    let base = spend_ix(&e.p, &s, &junk, buf);
    for (name, i, a, want) in [
        ("record", 7, bag_of(&e.p, &real.mint), 110),
        ("vault", 8, vault_of(&e.p, &real.mint), 100),
        ("mint", 9, real.mint, 110),
        ("vault as the recipient", 11, vault_of(&e.p, &junk.mint), 100),
        ("record of a stranger", 7, fake, 100),
    ] {
        let mut x = base.clone();
        x.accounts[i].pubkey = a;
        assert_eq!(code(e.l.send(&[x], &[&y])), Some(want), "{name}");
    }
    // SOL and coins do not turn into each other.
    let (sol, _) = e.p.deposit(&mut e.l, &user, None, SOL, GOLD).unwrap();
    let s = e.p.spend(&[sol], &[], 1, real.number, 900 * COIN, 0, to, y.pubkey());
    assert_eq!(code(e.go(&real, &s)), Some(5), "SOL as a coin");
    let s = e.p.spend(&[n], &[], 1, SOL, 900 * COIN, 0, user.pubkey(), y.pubkey());
    assert_eq!(code(e.p.transact(&mut e.l, &y, &s, SYS)), Some(5), "a coin as SOL");
    // The old instruction keeps one byte of the number: 257 must not become 1.
    let s = e.p.spend(&[n], &[], 1, junk.number, 900 * COIN, 0, user.pubkey(), y.pubkey());
    assert_eq!(junk.number, 257);
    let c = code(e.p.transact(&mut e.l, &y, &s, SYS));
    assert!(c.is_some(), "{c:?}");
    // And the short number in the new one.
    let mut s = e.p.spend(&[sol], &[], 1, SOL, GOLD, 0, to, y.pubkey());
    s.params = 1;
    assert_eq!(code(e.go(&real, &s)), Some(110));
    assert_eq!((e.total(&real), e.held(&real)), (900 * COIN, 900 * COIN));
    e.check_tree();
}
fn thief_program() -> Address {
    TOKEN
}

#[test]
fn switch_and_pause() {
    let mut e = env("deploy", 1);
    let (id, pool) = (e.p.id, e.p.pool);
    let user = e.user.insecure_clone();
    let admin = e.admin.insecure_clone();
    let c = e.pump();
    let n = e.hide(&c, 100 * COIN);
    assert_eq!(code(e.l.send(&[configure_ix(&e.p, user.pubkey(), 0, 0)], &[&user])), Some(105), "a stranger");
    assert_eq!(code(e.switch(1, 10_000_001)), Some(103), "the fee has a ceiling");
    assert_eq!(code(e.switch(4, 0)), Some(103));
    let m = e.mint(TOKEN_2022, mint22(PUMP));
    let closed = |e: &mut Env, why: &str| {
        let x = deposit_ix(&e.p, user.pubkey(), &c, &Note::new(c.number, COIN));
        assert_eq!(code(e.l.send(&[x], &[&user])), Some(107), "{why}: deposit");
        let x = add_ix(&e.p, m, TOKEN_2022, user.pubkey());
        assert_eq!(code(e.l.send(&[x], &[&user])), Some(107), "{why}: new coin");
    };
    e.switch(0, FEE).unwrap();
    closed(&mut e, "switched off");
    e.switch(1, FEE).unwrap();
    e.l.send(&[ix(id, 2, &[&[1], &[0; 66]], vec![w(pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    closed(&mut e, "pause");
    e.switch(0, FEE).unwrap();
    let s = e.out(&c, n, 40 * COIN, 0);
    e.go(&c, &s).expect("taking out works when everything is closed");

    // A new pool starts closed.
    let (p2, _) = Pool::create(&mut e.l, id, &user, &Config { pool_id: 3, ..Default::default() }).unwrap();
    assert_eq!(code(e.l.send(&[add_ix(&p2, m, TOKEN_2022, user.pubkey())], &[&user])), Some(107), "off until the admin opens it");
    // The fees of deposits are collected like the fees in SOL.
    let treasury = Keypair::new().pubkey();
    e.l.send(&[ix(id, 2, &[&[0], &[0; 34], treasury.as_ref()], vec![w(pool), rs(admin.pubkey())])], &[&admin]).unwrap();
    let v = e.p.vault(SOL);
    e.l.send(&[ix(id, 6, &[&[1]], vec![w(pool), w(v), w(treasury), rs(admin.pubkey()), r(SYS)])], &[&admin]).unwrap();
    assert_eq!(e.l.balance(&treasury), FEE as u64);
}

#[test]
fn griefing() {
    let mut e = env("deploy", 1);
    let user = e.user.insecure_clone();
    let m = e.mint(TOKEN_2022, mint22(PUMP));
    // Somebody funded the addresses beforehand.
    for a in [bag_of(&e.p, &m), vault_of(&e.p, &m)] {
        e.l.send(&[transfer(user.pubkey(), a, 1_000_000)], &[&user]).unwrap();
    }
    e.l.send(&[add_ix(&e.p, m, TOKEN_2022, user.pubkey())], &[&user]).expect("funded addresses do not block");
    let c = Coin { mint: m, token: TOKEN_2022, number: 256, mine: e.account(&m, TOKEN_2022, &user.pubkey(), 1 << 40), relayer: SYS };
    let n = e.hide(&c, 10 * COIN);
    // Coins sent straight to the vault belong to nobody and break nothing.
    let v = vault_of(&e.p, &m);
    let mut d = e.l.data(&v).unwrap();
    d[64..72].copy_from_slice(&(17 * COIN).to_le_bytes());
    e.l.put(v, TOKEN_2022, d);
    e.hide(&c, COIN);
    let s = e.out(&c, n, 10 * COIN, 0);
    e.go(&c, &s).unwrap();
    assert_eq!((e.total(&c), e.held(&c)), (COIN, 8 * COIN));
    // A wallet without enough coins, and without SOL for the fee.
    let x = deposit_ix(&e.p, user.pubkey(), &c, &Note::new(256, 1 << 50));
    assert!(e.l.send(&[x], &[&user]).is_err());
    let poor = e.l.fund(FEE as u64);
    let mine = e.account(&m, TOKEN_2022, &poor.pubkey(), COIN);
    let x = deposit_ix(&e.p, poor.pubkey(), &Coin { mine, ..c }, &Note::new(256, COIN));
    assert!(e.l.send(&[x], &[&poor]).is_err());
    assert_eq!(token_amount(&mut e.l, &mine), COIN, "nothing has moved");
}
