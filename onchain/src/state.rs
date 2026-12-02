//! Fixed-size accounts the desk owns.
//!
//! The vault is the desk's USDC token account. Its balance is pool cash, pool
//! fees, and USDC sitting in an open gift.

use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio::sysvars::rent::Rent;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};

use crate::cpi::check_program_id;
use phoenix_rise::ix::constants::SPL_TOKEN_PROGRAM_ID;

pub const SYSTEM_PROGRAM: Pubkey = [0u8; 32];

pub const TAG_DESK: u8 = 1;
pub const TAG_GIFT: u8 = 8;
pub const TAG_KEY: u8 = 9;

pub const DESK_SIZE: usize = 122;
pub const GIFT_SIZE: usize = 300;
pub const KEY_SIZE: usize = 1;

const GIFT_NOTE: usize = 128;

pub const GIFT_USDC: u8 = 0;
pub const GIFT_SHARES: u8 = 1;
pub const GIFT_POSITION: u8 = 2;

pub const GIFT_OPEN: u8 = 0;
pub const GIFT_CLAIMED: u8 = 1;
pub const GIFT_REFUNDED: u8 = 2;

#[derive(Clone, Copy)]
pub struct Desk {
    pub bump: u8,
    pub cash: u64,
    pub lent: u64,
    pub fees: u64,
    pub bad_debt: u64,
    pub desk_cash: u64,
    pub gift_escrow: u64,
    pub next_gift: u64,
    pub usdc_mint: [u8; 32],
    pub authority: [u8; 32],
}

#[derive(Clone)]
pub struct Gift {
    pub status: u8,
    pub id: u64,
    pub sender: [u8; 32],
    pub claim_key: [u8; 32],
    pub kind: u8,
    pub amount: u64,
    pub asset: [u8; 32],
    pub fee: u64,
    pub created: i64,
    pub expiry: i64,
    pub recipient: [u8; 32],
    pub note_len: u8,
    pub note: [u8; GIFT_NOTE],
}

pub fn fail(message: &str) -> ProgramError {
    msg!(message);
    ProgramError::InvalidAccountData
}

fn read_u64(data: &[u8], at: usize) -> u64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(bytes)
}

fn write_u64(data: &mut [u8], at: usize, value: u64) {
    data[at..at + 8].copy_from_slice(&value.to_le_bytes());
}

fn read_i64(data: &[u8], at: usize) -> i64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(bytes)
}

fn write_i64(data: &mut [u8], at: usize, value: i64) {
    data[at..at + 8].copy_from_slice(&value.to_le_bytes());
}

fn read_key(data: &[u8], at: usize) -> [u8; 32] {
    let mut key = [0u8; 32];
    key.copy_from_slice(&data[at..at + 32]);
    key
}

fn write_key(data: &mut [u8], at: usize, key: &[u8; 32]) {
    data[at..at + 32].copy_from_slice(key);
}

pub fn derive(seeds: &[&[u8]]) -> (Pubkey, u8) {
    find_program_address(seeds, &crate::ID)
}

pub fn require_key(account: &AccountInfo, expected: &Pubkey, message: &str) -> ProgramResult {
    if account.key() == expected {
        return Ok(());
    }
    Err(fail(message))
}

pub fn require_system(account: &AccountInfo) -> ProgramResult {
    if account.key() == &SYSTEM_PROGRAM {
        return Ok(());
    }
    Err(fail("marks: system program required"))
}

/// Create the account when it is empty. Returns the bump. An account this program
/// already owns is left as it is.
#[inline(never)]
pub fn open_account(
    payer: &AccountInfo,
    account: &AccountInfo,
    system: &AccountInfo,
    seeds: &[&[u8]],
    space: usize,
) -> Result<u8, ProgramError> {
    require_system(system)?;
    let (pda, bump) = derive(seeds);
    require_key(account, &pda, "marks: unexpected account")?;
    if account.owner() == &crate::ID && account.data_len() >= space {
        return Ok(bump);
    }
    if account.data_len() != 0 || account.lamports() != 0 {
        return Err(fail("marks: account is not empty"));
    }
    let bump_seed = [bump];
    let lamports = Rent::get()?.minimum_balance(space);
    let mut data = [0u8; 52];
    data[0..4].copy_from_slice(&0u32.to_le_bytes());
    data[4..12].copy_from_slice(&lamports.to_le_bytes());
    data[12..20].copy_from_slice(&(space as u64).to_le_bytes());
    data[20..52].copy_from_slice(&crate::ID);
    let instruction = Instruction {
        program_id: &SYSTEM_PROGRAM,
        accounts: &[
            AccountMeta::writable_signer(payer.key()),
            AccountMeta::writable_signer(account.key()),
        ],
        data: &data,
    };
    match seeds {
        [first] => {
            let signer_seeds = [Seed::from(*first), Seed::from(&bump_seed)];
            let signer = Signer::from(&signer_seeds);
            invoke_signed(&instruction, &[payer, account], &[signer])?;
        }
        [first, second] => {
            let signer_seeds = [Seed::from(*first), Seed::from(*second), Seed::from(&bump_seed)];
            let signer = Signer::from(&signer_seeds);
            invoke_signed(&instruction, &[payer, account], &[signer])?;
        }
        [first, second, third] => {
            let signer_seeds = [
                Seed::from(*first),
                Seed::from(*second),
                Seed::from(*third),
                Seed::from(&bump_seed),
            ];
            let signer = Signer::from(&signer_seeds);
            invoke_signed(&instruction, &[payer, account], &[signer])?;
        }
        _ => return Err(fail("marks: invalid account seeds")),
    }
    Ok(bump)
}

fn token_transfer(
    source: &AccountInfo,
    destination: &AccountInfo,
    authority: &AccountInfo,
    token_program: &AccountInfo,
    amount: u64,
    signer: &[Signer],
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    check_program_id(token_program, &SPL_TOKEN_PROGRAM_ID, "SPL Token")?;
    let mut data = [0u8; 9];
    data[0] = 3;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let authority_meta = if signer.is_empty() {
        AccountMeta::readonly_signer(authority.key())
    } else {
        AccountMeta::readonly_signer(authority.key())
    };
    let instruction = Instruction {
        program_id: token_program.key(),
        accounts: &[
            AccountMeta::writable(source.key()),
            AccountMeta::writable(destination.key()),
            authority_meta,
        ],
        data: &data,
    };
    invoke_signed(
        &instruction,
        &[source, destination, authority],
        signer,
    )
}

pub fn transfer_from_signer(
    source: &AccountInfo,
    destination: &AccountInfo,
    authority: &AccountInfo,
    token_program: &AccountInfo,
    amount: u64,
) -> ProgramResult {
    token_transfer(source, destination, authority, token_program, amount, &[])
}

pub fn transfer_from_desk(
    desk: &AccountInfo,
    source: &AccountInfo,
    destination: &AccountInfo,
    token_program: &AccountInfo,
    amount: u64,
    bump: u8,
) -> ProgramResult {
    let bump_seed = [bump];
    let seeds = [Seed::from(&b"desk"[..]), Seed::from(&bump_seed)];
    let signer = Signer::from(&seeds);
    token_transfer(
        source,
        destination,
        desk,
        token_program,
        amount,
        &[signer],
    )
}

pub fn token_mint_and_owner(account: &AccountInfo) -> Result<([u8; 32], [u8; 32]), ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < 64 {
        return Err(fail("marks: token account is short"));
    }
    Ok((read_key(&data, 0), read_key(&data, 32)))
}

pub fn require_vault(vault: &AccountInfo, desk: &Desk, desk_key: &Pubkey) -> ProgramResult {
    let (mint, owner) = token_mint_and_owner(vault)?;
    if mint != desk.usdc_mint || owner != *desk_key {
        return Err(fail("marks: vault does not belong to the desk"));
    }
    Ok(())
}

pub fn require_token_owner(
    token_account: &AccountInfo,
    mint: &[u8; 32],
    owner: &[u8; 32],
) -> ProgramResult {
    let (found_mint, found_owner) = token_mint_and_owner(token_account)?;
    if found_mint != *mint || found_owner != *owner {
        return Err(fail("marks: token account owner mismatch"));
    }
    Ok(())
}

pub fn load_desk(account: &AccountInfo) -> Result<Desk, ProgramError> {
    let (pda, _) = derive(&[b"desk"]);
    require_key(account, &pda, "marks: desk account mismatch")?;
    let data = account.try_borrow_data()?;
    if data.len() < DESK_SIZE || data[0] != TAG_DESK {
        return Err(fail("marks: desk is not open"));
    }
    Ok(Desk {
        bump: data[1],
        cash: read_u64(&data, 2),
        lent: read_u64(&data, 10),
        fees: read_u64(&data, 18),
        bad_debt: read_u64(&data, 26),
        desk_cash: read_u64(&data, 34),
        gift_escrow: read_u64(&data, 42),
        next_gift: read_u64(&data, 50),
        usdc_mint: read_key(&data, 58),
        authority: read_key(&data, 90),
    })
}

pub fn save_desk(account: &AccountInfo, desk: &Desk) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < DESK_SIZE {
        return Err(fail("marks: desk is not open"));
    }
    data[0] = TAG_DESK;
    data[1] = desk.bump;
    write_u64(&mut data, 2, desk.cash);
    write_u64(&mut data, 10, desk.lent);
    write_u64(&mut data, 18, desk.fees);
    write_u64(&mut data, 26, desk.bad_debt);
    write_u64(&mut data, 34, desk.desk_cash);
    write_u64(&mut data, 42, desk.gift_escrow);
    write_u64(&mut data, 50, desk.next_gift);
    write_key(&mut data, 58, &desk.usdc_mint);
    write_key(&mut data, 90, &desk.authority);
    Ok(())
}

pub fn load_gift(account: &AccountInfo) -> Result<Gift, ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < GIFT_SIZE || data[0] != TAG_GIFT {
        return Err(fail("marks: unknown gift"));
    }
    let mut note = [0u8; GIFT_NOTE];
    note.copy_from_slice(&data[172..300]);
    Ok(Gift {
        status: data[1],
        id: read_u64(&data, 2),
        sender: read_key(&data, 10),
        claim_key: read_key(&data, 42),
        kind: data[74],
        amount: read_u64(&data, 75),
        asset: read_key(&data, 83),
        fee: read_u64(&data, 115),
        created: read_i64(&data, 123),
        expiry: read_i64(&data, 131),
        recipient: read_key(&data, 139),
        note_len: data[171],
        note,
    })
}

pub fn save_gift(account: &AccountInfo, gift: &Gift) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < GIFT_SIZE {
        return Err(fail("marks: unknown gift"));
    }
    data[0] = TAG_GIFT;
    data[1] = gift.status;
    write_u64(&mut data, 2, gift.id);
    write_key(&mut data, 10, &gift.sender);
    write_key(&mut data, 42, &gift.claim_key);
    data[74] = gift.kind;
    write_u64(&mut data, 75, gift.amount);
    write_key(&mut data, 83, &gift.asset);
    write_u64(&mut data, 115, gift.fee);
    write_i64(&mut data, 123, gift.created);
    write_i64(&mut data, 131, gift.expiry);
    write_key(&mut data, 139, &gift.recipient);
    data[171] = gift.note_len;
    data[172..300].copy_from_slice(&gift.note);
    Ok(())
}

pub fn mark_key_used(account: &AccountInfo) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data[0] == TAG_KEY {
        return Err(fail("marks: claim key already used"));
    }
    data[0] = TAG_KEY;
    Ok(())
}
