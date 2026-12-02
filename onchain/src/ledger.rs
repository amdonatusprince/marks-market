//! The Marks ledger.
//!
//! Phoenix publishes the mark. This program keeps the USDC seat, the perp
//! position, the loan and the gift. A gift sits here until the recipient claims
//! it in a later transaction, which is what moves the position.

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::sysvars::clock::Clock;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};
use sha2::{Digest, Sha256};

use crate::cpi::require_signer;
use crate::ed25519::{self, claim_message, register_message};
use crate::rules::{self, platform_fee};
use crate::state::{self, Desk, DESK_SIZE};

pub const TAG_SEAT: u8 = 10;
pub const TAG_BOOK: u8 = 11;
pub const TAG_MARK: u8 = 12;

pub const SEAT_SIZE: usize = 10;
pub const BOOK_SIZE: usize = 68;
pub const MARK_SIZE: usize = 18;

const MARK_MAX_AGE: i64 = 60;
const UNIT: i128 = 1_000_000;

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct AmountParams {
    pub amount: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct MarkParams {
    pub symbol: String,
    pub quote: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct CommitParams {
    pub symbol: String,
    pub amount: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct TradeParams {
    pub symbol: String,
    pub side: u8,
    pub micro: u64,
    pub leverage: u16,
    pub stop_atoms: u64,
    pub take_atoms: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct BorrowParams {
    pub symbol: String,
    pub amount: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct GiftParams {
    pub kind: u8,
    pub amount: u64,
    pub symbol: String,
    pub claim_key: [u8; 32],
    pub expiry_days: u32,
    pub note: Vec<u8>,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct ClaimParams {
    pub gift_id: u64,
    pub symbol: String,
}

#[derive(Clone, Copy)]
struct Seat {
    bump: u8,
    cash: u64,
}

#[derive(Clone, Copy)]
struct Book {
    bump: u8,
    frozen: u8,
    base: i64,
    entry: u64,
    collateral: u64,
    debt: u64,
    stop: u64,
    take: u64,
    gift: u64,
}

#[derive(Clone, Copy)]
struct Mark {
    bump: u8,
    quote: u64,
    updated: i64,
}

pub fn symbol_hash(symbol: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(symbol.as_bytes());
    hasher.finalize().into()
}

pub(crate) fn checked_symbol(symbol: &str) -> Result<&str, pinocchio::program_error::ProgramError> {
    if symbol.is_empty() || symbol.len() > 31 {
        return Err(state::fail("marks: unknown market"));
    }
    if !symbol.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(state::fail("marks: unknown market"));
    }
    Ok(symbol)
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

fn load_seat(account: &AccountInfo) -> Result<Seat, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < SEAT_SIZE || data[0] != TAG_SEAT {
        return Ok(Seat { bump: 0, cash: 0 });
    }
    Ok(Seat {
        bump: data[1],
        cash: read_u64(&data, 2),
    })
}

fn save_seat(account: &AccountInfo, seat: &Seat) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < SEAT_SIZE {
        return Err(state::fail("marks: seat is not open"));
    }
    data[0] = TAG_SEAT;
    data[1] = seat.bump;
    write_u64(&mut data, 2, seat.cash);
    Ok(())
}

fn load_book(account: &AccountInfo) -> Result<Book, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < BOOK_SIZE || data[0] != TAG_BOOK {
        return Err(state::fail("marks: position is not open"));
    }
    Ok(Book {
        bump: data[1],
        frozen: data[2],
        base: read_i64(&data, 4),
        entry: read_u64(&data, 12),
        collateral: read_u64(&data, 20),
        debt: read_u64(&data, 28),
        stop: read_u64(&data, 36),
        take: read_u64(&data, 44),
        gift: read_u64(&data, 52),
    })
}

fn save_book(account: &AccountInfo, book: &Book) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < BOOK_SIZE {
        return Err(state::fail("marks: position is not open"));
    }
    data[0] = TAG_BOOK;
    data[1] = book.bump;
    data[2] = book.frozen;
    write_i64(&mut data, 4, book.base);
    write_u64(&mut data, 12, book.entry);
    write_u64(&mut data, 20, book.collateral);
    write_u64(&mut data, 28, book.debt);
    write_u64(&mut data, 36, book.stop);
    write_u64(&mut data, 44, book.take);
    write_u64(&mut data, 52, book.gift);
    Ok(())
}

fn empty_book(bump: u8) -> Book {
    Book {
        bump,
        frozen: 0,
        base: 0,
        entry: 0,
        collateral: 0,
        debt: 0,
        stop: 0,
        take: 0,
        gift: 0,
    }
}

fn book_or_empty(account: &AccountInfo, bump: u8) -> Result<Book, pinocchio::program_error::ProgramError> {
    if account.try_borrow_data()?[0] == TAG_BOOK {
        return load_book(account);
    }
    Ok(empty_book(bump))
}

fn load_mark(account: &AccountInfo) -> Result<Mark, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < MARK_SIZE || data[0] != TAG_MARK {
        return Err(state::fail("marks: the mark is stale"));
    }
    Ok(Mark {
        bump: data[1],
        quote: read_u64(&data, 2),
        updated: read_i64(&data, 10),
    })
}

fn save_mark(account: &AccountInfo, mark: &Mark) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < MARK_SIZE {
        return Err(state::fail("marks: the mark is stale"));
    }
    data[0] = TAG_MARK;
    data[1] = mark.bump;
    write_u64(&mut data, 2, mark.quote);
    write_i64(&mut data, 10, mark.updated);
    Ok(())
}

fn open_seat(
    payer: &AccountInfo,
    trader: &AccountInfo,
    seat: &AccountInfo,
    system: &AccountInfo,
) -> Result<Seat, pinocchio::program_error::ProgramError> {
    let bump = state::open_account(payer, seat, system, &[b"seat", trader.key()], SEAT_SIZE)?;
    let mut loaded = load_seat(seat)?;
    if seat.try_borrow_data()?[0] != TAG_SEAT {
        loaded.bump = bump;
        save_seat(seat, &loaded)?;
    }
    Ok(load_seat(seat)?)
}

fn open_book(
    payer: &AccountInfo,
    trader: &AccountInfo,
    symbol: &str,
    book: &AccountInfo,
    system: &AccountInfo,
) -> Result<Book, pinocchio::program_error::ProgramError> {
    let hash = symbol_hash(symbol);
    let bump = state::open_account(payer, book, system, &[b"book", trader.key(), &hash], BOOK_SIZE)?;
    if book.try_borrow_data()?[0] != TAG_BOOK {
        save_book(book, &empty_book(bump))?;
    }
    load_book(book)
}

fn ensure_desk(
    payer: &AccountInfo,
    desk_account: &AccountInfo,
    system: &AccountInfo,
    usdc_mint: [u8; 32],
) -> Result<Desk, pinocchio::program_error::ProgramError> {
    state::require_key(
        desk_account,
        &state::derive(&[b"desk"]).0,
        "marks: desk account mismatch",
    )?;
    if desk_account.owner() == &crate::ID && desk_account.data_len() >= DESK_SIZE {
        let desk = state::load_desk(desk_account)?;
        if desk.usdc_mint != usdc_mint {
            return Err(state::fail("marks: USDC mint mismatch"));
        }
        return Ok(desk);
    }
    let bump = state::open_account(payer, desk_account, system, &[b"desk"], DESK_SIZE)?;
    let desk = Desk {
        bump,
        cash: 0,
        lent: 0,
        fees: 0,
        bad_debt: 0,
        desk_cash: 0,
        gift_escrow: 0,
        next_gift: 1,
        usdc_mint,
        authority: *payer.key(),
    };
    state::save_desk(desk_account, &desk)?;
    msg!("marks: desk open");
    Ok(desk)
}

fn take_seat(seat: &mut Seat, amount: u64) -> ProgramResult {
    if amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    if seat.cash < amount {
        return Err(state::fail("marks: the Marks balance is short"));
    }
    seat.cash -= amount;
    Ok(())
}

fn pnl_of(book: &Book, mark: u64) -> Result<i128, pinocchio::program_error::ProgramError> {
    if book.base == 0 || book.entry == 0 || mark == 0 {
        return Ok(0);
    }
    let diff = mark as i128 - book.entry as i128;
    diff.checked_mul(book.base as i128)
        .and_then(|value| value.checked_div(UNIT))
        .ok_or_else(|| state::fail("marks: overflow"))
}

fn equity_of(book: &Book, mark: u64) -> Result<i128, pinocchio::program_error::ProgramError> {
    Ok(book.collateral as i128 + pnl_of(book, mark)? - book.debt as i128)
}

fn apply_pnl(desk: &mut Desk, book: &mut Book, pnl: i128) -> ProgramResult {
    if pnl == 0 {
        return Ok(());
    }
    if pnl > 0 {
        let gain = u64::try_from(pnl).map_err(|_| state::fail("marks: overflow"))?;
        if desk.cash < gain {
            return Err(state::fail("marks: the pool cannot pay this gain"));
        }
        desk.cash -= gain;
        book.collateral = book
            .collateral
            .checked_add(gain)
            .ok_or_else(|| state::fail("marks: overflow"))?;
        return Ok(());
    }
    let loss = u64::try_from(-pnl).map_err(|_| state::fail("marks: overflow"))?;
    let taken = loss.min(book.collateral);
    book.collateral -= taken;
    desk.cash = desk
        .cash
        .checked_add(taken)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    if taken < loss {
        desk.bad_debt = desk.bad_debt.saturating_add(loss - taken);
    }
    Ok(())
}

fn apply_fill(book: &mut Book, desk: &mut Desk, bid: bool, micro: u64, mark: u64) -> ProgramResult {
    if micro == 0 || mark == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    let signed = if bid {
        i64::try_from(micro).map_err(|_| state::fail("marks: overflow"))?
    } else {
        -i64::try_from(micro).map_err(|_| state::fail("marks: overflow"))?
    };
    let previous = book.base;
    let same = previous == 0 || previous.signum() == signed.signum();
    if same {
        let prev_micro = previous.unsigned_abs();
        let next_micro = prev_micro
            .checked_add(micro)
            .ok_or_else(|| state::fail("marks: overflow"))?;
        book.entry = if next_micro == 0 {
            mark
        } else {
            let blended = (book.entry as u128)
                .saturating_mul(prev_micro as u128)
                .saturating_add((mark as u128).saturating_mul(micro as u128));
            u64::try_from(blended / next_micro as u128).map_err(|_| state::fail("marks: overflow"))?
        };
        book.base = previous
            .checked_add(signed)
            .ok_or_else(|| state::fail("marks: overflow"))?;
        return Ok(());
    }
    let closed = previous.unsigned_abs().min(micro);
    let direction: i128 = if previous > 0 { 1 } else { -1 };
    let pnl = (mark as i128 - book.entry as i128) * closed as i128 * direction / UNIT;
    apply_pnl(desk, book, pnl)?;
    let next = previous
        .checked_add(signed)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    if next == 0 {
        book.base = 0;
        book.entry = 0;
        book.stop = 0;
        book.take = 0;
        return Ok(());
    }
    if next.signum() != previous.signum() {
        book.entry = mark;
    }
    book.base = next;
    Ok(())
}

fn cover_margin(seat: &mut Seat, book: &mut Book, leverage: u16) -> ProgramResult {
    if book.base == 0 {
        return Ok(());
    }
    let leverage = u128::from(leverage.max(1));
    let notional = (book.base.unsigned_abs() as u128)
        .saturating_mul(book.entry as u128)
        / UNIT as u128;
    let need = u64::try_from(notional / leverage).map_err(|_| state::fail("marks: overflow"))?;
    if book.collateral >= need {
        return Ok(());
    }
    let short = need - book.collateral;
    take_seat(seat, short)?;
    book.collateral = book
        .collateral
        .checked_add(short)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    Ok(())
}

fn release_flat(seat: &mut Seat, book: &mut Book) {
    if book.base == 0 && book.debt == 0 && book.frozen == 0 {
        seat.cash = seat.cash.saturating_add(book.collateral);
        book.collateral = 0;
    }
}

fn protect(book: &mut Book, stop_atoms: u64, take_atoms: u64) {
    if book.base == 0 || book.entry == 0 {
        book.stop = 0;
        book.take = 0;
        return;
    }
    book.stop = level(book, stop_atoms, true).unwrap_or(0);
    book.take = level(book, take_atoms, false).unwrap_or(0);
}

fn level(book: &Book, dollars: u64, loss: bool) -> Option<u64> {
    if dollars == 0 {
        return None;
    }
    let notional = (book.base.unsigned_abs() as u128).saturating_mul(book.entry as u128) / UNIT as u128;
    if notional == 0 {
        return None;
    }
    let delta = (book.entry as u128).saturating_mul(dollars as u128) / notional;
    let long = book.base > 0;
    let next = if loss == long {
        (book.entry as u128).checked_sub(delta)?
    } else {
        book.entry as u128 + delta
    };
    let quote = u64::try_from(next).ok()?;
    if quote == 0 { None } else { Some(quote) }
}

fn fresh_mark(mark_account: &AccountInfo) -> Result<u64, pinocchio::program_error::ProgramError> {
    let mark = load_mark(mark_account)?;
    let now = Clock::get()?.unix_timestamp;
    if mark.quote == 0 || now.saturating_sub(mark.updated) > MARK_MAX_AGE {
        return Err(state::fail("marks: the mark is stale"));
    }
    Ok(mark.quote)
}

fn require_book(book: &AccountInfo, trader: &[u8; 32], symbol: &str) -> ProgramResult {
    let hash = symbol_hash(symbol);
    state::require_key(
        book,
        &state::derive(&[b"book", trader, &hash]).0,
        "marks: position account mismatch",
    )
}

/// 0 trader, 1 desk, 2 seat, 3 trader USDC, 4 vault, 5 token program, 6 system.
#[inline(never)]
pub(crate) fn deposit(accounts: &[AccountInfo], params: &AmountParams) -> ProgramResult {
    let [trader, desk_account, seat_account, trader_usdc, vault, token_program, system] = accounts
    else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    if params.amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    let (mint, owner) = state::token_mint_and_owner(trader_usdc)?;
    if owner != *trader.key() {
        return Err(state::fail("marks: token account owner mismatch"));
    }
    let desk = ensure_desk(trader, desk_account, system, mint)?;
    state::require_vault(vault, &desk, desk_account.key())?;
    let mut seat = open_seat(trader, trader, seat_account, system)?;
    seat.cash = seat
        .cash
        .checked_add(params.amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    state::transfer_from_signer(trader_usdc, vault, trader, token_program, params.amount)?;
    msg!("marks: USDC deposited");
    Ok(())
}

/// 0 trader, 1 desk, 2 seat, 3 trader USDC, 4 vault, 5 token program.
#[inline(never)]
pub(crate) fn withdraw(accounts: &[AccountInfo], params: &AmountParams) -> ProgramResult {
    let [trader, desk_account, seat_account, trader_usdc, vault, token_program] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let desk = state::load_desk(desk_account)?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", trader.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mut seat = load_seat(seat_account)?;
    take_seat(&mut seat, params.amount)?;
    state::require_token_owner(trader_usdc, &desk.usdc_mint, trader.key())?;
    state::require_vault(vault, &desk, desk_account.key())?;
    save_seat(seat_account, &seat)?;
    state::transfer_from_desk(
        desk_account,
        vault,
        trader_usdc,
        token_program,
        params.amount,
        desk.bump,
    )?;
    msg!("marks: USDC withdrawn");
    Ok(())
}

/// 0 authority, 1 desk, 2 mark, 3 system.
#[inline(never)]
pub(crate) fn post_mark(accounts: &[AccountInfo], params: &MarkParams) -> ProgramResult {
    let [authority, desk_account, mark_account, system] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(authority, "authority")?;
    let symbol = checked_symbol(&params.symbol)?;
    if params.quote == 0 {
        return Err(state::fail("marks: the mark is stale"));
    }
    let desk = state::load_desk(desk_account)?;
    if desk.authority != *authority.key() {
        return Err(state::fail("marks: the mark is stale"));
    }
    let hash = symbol_hash(symbol);
    let bump = state::open_account(authority, mark_account, system, &[b"mark", &hash], MARK_SIZE)?;
    let now = Clock::get()?.unix_timestamp;
    save_mark(
        mark_account,
        &Mark {
            bump,
            quote: params.quote,
            updated: now,
        },
    )?;
    msg!("marks: mark posted");
    Ok(())
}

/// 0 trader, 1 seat, 2 book, 3 system.
#[inline(never)]
pub(crate) fn commit(accounts: &[AccountInfo], params: &CommitParams) -> ProgramResult {
    let [trader, seat_account, book_account, system] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let symbol = checked_symbol(&params.symbol)?;
    let mut seat = open_seat(trader, trader, seat_account, system)?;
    let mut book = open_book(trader, trader, symbol, book_account, system)?;
    if book.frozen == 1 {
        return Err(state::fail("marks: position is gifted"));
    }
    take_seat(&mut seat, params.amount)?;
    book.collateral = book
        .collateral
        .checked_add(params.amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_seat(seat_account, &seat)?;
    save_book(book_account, &book)?;
    msg!("marks: margin committed");
    Ok(())
}

/// Move seat cash into the lending pool. The tokens already sit in the vault.
/// 0 trader, 1 desk, 2 seat.
#[inline(never)]
pub(crate) fn supply(accounts: &[AccountInfo], params: &AmountParams) -> ProgramResult {
    let [trader, desk_account, seat_account] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", trader.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mut desk = state::load_desk(desk_account)?;
    let mut seat = load_seat(seat_account)?;
    take_seat(&mut seat, params.amount)?;
    desk.cash = desk
        .cash
        .checked_add(params.amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: pool supplied");
    Ok(())
}

/// 0 trader, 1 desk, 2 seat, 3 book, 4 mark, 5 system.
#[inline(never)]
pub(crate) fn trade(accounts: &[AccountInfo], params: &TradeParams) -> ProgramResult {
    let [trader, desk_account, seat_account, book_account, mark_account, system] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let symbol = checked_symbol(&params.symbol)?;
    if params.side > 1 || params.leverage == 0 || params.leverage > 50 {
        return Err(state::fail("marks: unknown order"));
    }
    let hash = symbol_hash(symbol);
    state::require_key(
        mark_account,
        &state::derive(&[b"mark", &hash]).0,
        "marks: mark account mismatch",
    )?;
    let mark = fresh_mark(mark_account)?;
    let mut desk = state::load_desk(desk_account)?;
    let mut seat = open_seat(trader, trader, seat_account, system)?;
    let mut book = open_book(trader, trader, symbol, book_account, system)?;
    if book.frozen == 1 {
        return Err(state::fail("marks: position is gifted"));
    }
    let before = book.base;
    apply_fill(&mut book, &mut desk, params.side == 0, params.micro, mark)?;
    let reduced = before != 0
        && book.base.signum() == before.signum()
        && book.base.unsigned_abs() < before.unsigned_abs();
    if !reduced {
        cover_margin(&mut seat, &mut book, params.leverage)?;
    }
    if !(reduced && params.stop_atoms == 0 && params.take_atoms == 0) {
        protect(&mut book, params.stop_atoms, params.take_atoms);
    }
    release_flat(&mut seat, &mut book);
    save_seat(seat_account, &seat)?;
    save_book(book_account, &book)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: position updated");
    Ok(())
}

/// 0 trader, 1 desk, 2 seat, 3 book, 4 mark.
#[inline(never)]
pub(crate) fn borrow(accounts: &[AccountInfo], params: &BorrowParams) -> ProgramResult {
    let [trader, desk_account, seat_account, book_account, mark_account] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let symbol = checked_symbol(&params.symbol)?;
    require_book(book_account, trader.key(), symbol)?;
    let hash = symbol_hash(symbol);
    state::require_key(
        mark_account,
        &state::derive(&[b"mark", &hash]).0,
        "marks: mark account mismatch",
    )?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", trader.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mark = fresh_mark(mark_account)?;
    let mut book = load_book(book_account)?;
    if book.frozen == 1 || book.base == 0 {
        return Err(state::fail("marks: position is gifted"));
    }
    let (amount, fee, gross) = loan_gross(params.amount)?;
    let equity = equity_of(&book, mark)?;
    if equity <= 0 || (gross as i128) > equity / 2 {
        return Err(state::fail("marks: not enough free collateral"));
    }
    let mut desk = state::load_desk(desk_account)?;
    if desk.cash < amount {
        return Err(state::fail("marks: the pool is empty"));
    }
    desk.cash -= amount;
    desk.lent = desk
        .lent
        .checked_add(gross)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    desk.fees = desk
        .fees
        .checked_add(fee)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    book.debt = book
        .debt
        .checked_add(gross)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    let mut seat = load_seat(seat_account)?;
    seat.cash = seat
        .cash
        .checked_add(amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_book(book_account, &book)?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: perp loan opened");
    Ok(())
}

/// 0 trader, 1 desk, 2 seat, 3 book.
#[inline(never)]
pub(crate) fn repay(accounts: &[AccountInfo], params: &BorrowParams) -> ProgramResult {
    let [trader, desk_account, seat_account, book_account] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let symbol = checked_symbol(&params.symbol)?;
    require_book(book_account, trader.key(), symbol)?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", trader.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mut book = load_book(book_account)?;
    if params.amount == 0 || params.amount > book.debt {
        return Err(state::fail("marks: that is more than the loan"));
    }
    let mut seat = load_seat(seat_account)?;
    take_seat(&mut seat, params.amount)?;
    book.debt -= params.amount;
    let mut desk = state::load_desk(desk_account)?;
    desk.cash = desk
        .cash
        .checked_add(params.amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    desk.lent = desk.lent.saturating_sub(params.amount);
    release_flat(&mut seat, &mut book);
    save_book(book_account, &book)?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: perp loan repaid");
    Ok(())
}

/// 0 sender, 1 desk, 2 seat, 3 book, 4 gift, 5 claim key, 6 system, 7 instructions.
#[inline(never)]
pub(crate) fn create_gift(accounts: &[AccountInfo], params: &GiftParams) -> ProgramResult {
    let [sender, desk_account, seat_account, book_account, gift_account, key_account, system, instructions, ..] =
        accounts
    else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(sender, "sender")?;
    if !(rules::MIN_GIFT_DAYS..=rules::MAX_GIFT_DAYS).contains(&params.expiry_days) {
        return Err(state::fail("marks: expiry must be 1 to 90 days"));
    }
    if params.note.len() > rules::MAX_NOTE_BYTES {
        return Err(state::fail("marks: note is too long"));
    }
    ed25519::require_signed(instructions, &params.claim_key, &register_message(sender.key()))?;
    let mut desk = state::load_desk(desk_account)?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", sender.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mut seat = load_seat(seat_account)?;
    let gift_id = desk.next_gift;
    state::require_key(
        gift_account,
        &state::derive(&[b"gift", &gift_id.to_le_bytes()]).0,
        "marks: gift account mismatch",
    )?;
    let mut carved: Option<Book> = None;
    let (amount, asset, fee) = match params.kind {
        state::GIFT_USDC => {
            if params.amount == 0 {
                return Err(state::fail("marks: size is zero"));
            }
            let fee = platform_fee(params.amount).ok_or_else(|| state::fail("marks: overflow"))?;
            take_seat(&mut seat, params.amount.checked_add(fee).ok_or_else(|| state::fail("marks: overflow"))?)?;
            desk.gift_escrow = desk
                .gift_escrow
                .checked_add(params.amount)
                .ok_or_else(|| state::fail("marks: overflow"))?;
            (params.amount, [0u8; 32], fee)
        }
        state::GIFT_POSITION => {
            let symbol = checked_symbol(&params.symbol)?;
            require_book(book_account, sender.key(), symbol)?;
            let mut book = load_book(book_account)?;
            if book.base == 0 || book.frozen == 1 {
                return Err(state::fail("marks: no position to gift"));
            }
            let mut packed = [0u8; 32];
            packed[0] = symbol.len() as u8;
            packed[1..1 + symbol.len()].copy_from_slice(symbol.as_bytes());
            if params.amount == 0 {
                let equity = book.collateral.saturating_sub(book.debt);
                let fee = platform_fee(equity).unwrap_or(0);
                if fee > 0 {
                    take_seat(&mut seat, fee)?;
                }
                book.frozen = 1;
                book.gift = gift_id;
                save_book(book_account, &book)?;
                (0, packed, fee)
            } else {
                let mark_account = accounts
                    .get(8)
                    .ok_or_else(|| state::fail("marks: the mark is stale"))?;
                state::require_key(
                    mark_account,
                    &state::derive(&[b"mark", &symbol_hash(symbol)]).0,
                    "marks: mark account mismatch",
                )?;
                let mark = fresh_mark(mark_account)?;
                let equity = equity_of(&book, mark)?;
                if equity <= 0 {
                    return Err(state::fail("marks: the position has no equity"));
                }
                let equity = u64::try_from(equity).map_err(|_| state::fail("marks: overflow"))?;
                if params.amount > equity {
                    return Err(state::fail("marks: that is more than the position"));
                }
                if params.note.len() > SLICE_NOTE {
                    return Err(state::fail("marks: note is too long"));
                }
                let slice = carve(&book, params.amount, equity)?;
                book.base -= slice.base;
                book.collateral = book.collateral.saturating_sub(slice.collateral);
                book.debt = book.debt.saturating_sub(slice.debt);
                if book.base == 0 {
                    book = empty_book(book.bump);
                }
                save_book(book_account, &book)?;
                carved = Some(slice);
                let fee = platform_fee(params.amount).unwrap_or(0);
                if fee > 0 {
                    take_seat(&mut seat, fee)?;
                }
                (params.amount, packed, fee)
            }
        }
        state::GIFT_SHARES => {
            let symbol = checked_symbol(&params.symbol)?;
            let mark = accounts
                .get(8)
                .ok_or_else(|| state::fail("marks: the stock price is not posted"))?;
            let fee = crate::shares::lock_for_gift(
                sender,
                sender,
                book_account,
                system,
                symbol,
                params.amount,
                mark,
            )?;
            if fee > 0 {
                take_seat(&mut seat, fee)?;
            }
            let mut packed = [0u8; 32];
            packed[0] = symbol.len() as u8;
            packed[1..1 + symbol.len()].copy_from_slice(symbol.as_bytes());
            (params.amount, packed, fee)
        }
        _ => return Err(state::fail("marks: unknown gift")),
    };
    desk.fees = desk
        .fees
        .checked_add(fee)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    desk.next_gift = gift_id
        .checked_add(1)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    let now = Clock::get()?.unix_timestamp;
    let mut note = [0u8; 128];
    note[..params.note.len()].copy_from_slice(&params.note);
    if let Some(slice) = carved {
        write_slice(&mut note, &slice);
    }
    state::open_account(sender, key_account, system, &[b"key", &params.claim_key], state::KEY_SIZE)?;
    state::mark_key_used(key_account)?;
    state::open_account(
        sender,
        gift_account,
        system,
        &[b"gift", &gift_id.to_le_bytes()],
        state::GIFT_SIZE,
    )?;
    state::save_gift(
        gift_account,
        &state::Gift {
            status: state::GIFT_OPEN,
            id: gift_id,
            sender: *sender.key(),
            claim_key: params.claim_key,
            kind: params.kind,
            amount,
            asset,
            fee,
            created: now,
            expiry: now + i64::from(params.expiry_days) * rules::DAY_SECONDS,
            recipient: [0u8; 32],
            note_len: params.note.len() as u8,
            note,
        },
    )?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: gift opened");
    Ok(())
}

/// 0 recipient, 1 desk, 2 gift, 3 sender book, 4 recipient book, 5 recipient seat,
/// 6 system, 7 instructions.
#[inline(never)]
pub(crate) fn claim_gift(accounts: &[AccountInfo], params: &ClaimParams) -> ProgramResult {
    let [recipient, desk_account, gift_account, sender_book, recipient_book, seat_account, system, instructions] =
        accounts
    else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(recipient, "recipient")?;
    let mut gift = open_gift(gift_account, params.gift_id, true)?;
    ed25519::require_signed(
        instructions,
        &gift.claim_key,
        &claim_message(params.gift_id, recipient.key()),
    )?;
    let mut desk = state::load_desk(desk_account)?;
    match gift.kind {
        state::GIFT_USDC => {
            let mut seat = open_seat(recipient, recipient, seat_account, system)?;
            if desk.gift_escrow < gift.amount {
                return Err(state::fail("marks: gift escrow is short"));
            }
            desk.gift_escrow -= gift.amount;
            seat.cash = seat
                .cash
                .checked_add(gift.amount)
                .ok_or_else(|| state::fail("marks: overflow"))?;
            save_seat(seat_account, &seat)?;
        }
        state::GIFT_POSITION => {
            let symbol = symbol_of(&gift.asset)?;
            if !params.symbol.is_empty() && params.symbol != symbol {
                return Err(state::fail("marks: unknown market"));
            }
            require_book(sender_book, &gift.sender, symbol)?;
            if gift.amount > 0 {
                let slice = read_slice(&gift.note)?;
                if sender_book.key() == recipient_book.key() {
                    let mut source = load_book(sender_book)?;
                    restore(&mut source, &slice)?;
                    save_book(sender_book, &source)?;
                } else {
                    let bump = state::open_account(
                        recipient,
                        recipient_book,
                        system,
                        &[b"book", recipient.key(), &symbol_hash(symbol)],
                        BOOK_SIZE,
                    )?;
                    let mut dest = book_or_empty(recipient_book, bump)?;
                    if dest.base != 0 || dest.debt != 0 || dest.collateral != 0 {
                        return Err(state::fail("marks: close your position on this market first"));
                    }
                    dest.base = slice.base;
                    dest.entry = slice.entry;
                    dest.collateral = slice.collateral;
                    dest.debt = slice.debt;
                    save_book(recipient_book, &dest)?;
                }
            } else {
            let mut source = load_book(sender_book)?;
            if source.frozen != 1 || source.gift != gift.id {
                return Err(state::fail("marks: no position to gift"));
            }
            if sender_book.key() == recipient_book.key() {
                source.frozen = 0;
                source.gift = 0;
                save_book(sender_book, &source)?;
            } else {
                let bump = state::open_account(
                    recipient,
                    recipient_book,
                    system,
                    &[b"book", recipient.key(), &symbol_hash(symbol)],
                    BOOK_SIZE,
                )?;
                let mut dest = book_or_empty(recipient_book, bump)?;
                if dest.base != 0 || dest.debt != 0 || dest.collateral != 0 {
                    return Err(state::fail("marks: close your position on this market first"));
                }
                dest.base = source.base;
                dest.entry = source.entry;
                dest.collateral = source.collateral;
                dest.debt = source.debt;
                dest.stop = source.stop;
                dest.take = source.take;
                dest.frozen = 0;
                dest.gift = 0;
                source = empty_book(source.bump);
                save_book(sender_book, &source)?;
                save_book(recipient_book, &dest)?;
            }
            }
        }
        state::GIFT_SHARES => {
            let symbol = symbol_of(&gift.asset)?;
            if !params.symbol.is_empty() && params.symbol != symbol {
                return Err(state::fail("marks: unknown market"));
            }
            crate::shares::deliver_gift(
                recipient,
                &gift.sender,
                sender_book,
                recipient,
                recipient_book,
                system,
                symbol,
                gift.amount,
            )?;
        }
        _ => return Err(state::fail("marks: unknown gift")),
    }
    let now = Clock::get()?.unix_timestamp;
    gift.status = state::GIFT_CLAIMED;
    gift.recipient = *recipient.key();
    gift.expiry = gift.expiry.min(now);
    state::save_gift(gift_account, &gift)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: gift claimed");
    Ok(())
}

/// 0 sender, 1 desk, 2 gift, 3 seat, 4 book.
#[inline(never)]
pub(crate) fn cancel_gift(accounts: &[AccountInfo], params: &ClaimParams, refunded: bool) -> ProgramResult {
    let [sender, desk_account, gift_account, seat_account, book_account] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(sender, "sender")?;
    let mut gift = open_gift(gift_account, params.gift_id, false)?;
    if gift.sender != *sender.key() {
        return Err(state::fail("marks: gift is closed"));
    }
    let now = Clock::get()?.unix_timestamp;
    if refunded && now < gift.expiry {
        return Err(state::fail("marks: gift is still open"));
    }
    let mut desk = state::load_desk(desk_account)?;
    state::require_key(
        seat_account,
        &state::derive(&[b"seat", sender.key()]).0,
        "marks: seat account mismatch",
    )?;
    let mut seat = load_seat(seat_account)?;
    match gift.kind {
        state::GIFT_USDC => {
            if desk.gift_escrow < gift.amount {
                return Err(state::fail("marks: gift escrow is short"));
            }
            desk.gift_escrow -= gift.amount;
            seat.cash = seat
                .cash
                .checked_add(gift.amount)
                .ok_or_else(|| state::fail("marks: overflow"))?;
        }
        state::GIFT_POSITION => {
            let symbol = symbol_of(&gift.asset)?;
            require_book(book_account, sender.key(), symbol)?;
            let mut book = load_book(book_account)?;
            if gift.amount > 0 {
                let slice = read_slice(&gift.note)?;
                restore(&mut book, &slice)?;
                save_book(book_account, &book)?;
            } else {
                if book.gift != gift.id {
                    return Err(state::fail("marks: no position to gift"));
                }
                book.frozen = 0;
                book.gift = 0;
                save_book(book_account, &book)?;
            }
        }
        state::GIFT_SHARES => {
            let symbol = symbol_of(&gift.asset)?;
            crate::shares::release_gift(sender, book_account, symbol, gift.amount)?;
        }
        _ => return Err(state::fail("marks: unknown gift")),
    }
    gift.status = if refunded { state::GIFT_REFUNDED } else { 3 };
    state::save_gift(gift_account, &gift)?;
    save_seat(seat_account, &seat)?;
    state::save_desk(desk_account, &desk)?;
    msg!("marks: gift returned");
    Ok(())
}

fn open_gift(
    gift_account: &AccountInfo,
    gift_id: u64,
    must_be_current: bool,
) -> Result<state::Gift, pinocchio::program_error::ProgramError> {
    state::require_key(
        gift_account,
        &state::derive(&[b"gift", &gift_id.to_le_bytes()]).0,
        "marks: gift account mismatch",
    )?;
    let gift = state::load_gift(gift_account)?;
    if gift.id != gift_id || gift.status != state::GIFT_OPEN {
        return Err(state::fail("marks: gift is closed"));
    }
    if must_be_current && Clock::get()?.unix_timestamp >= gift.expiry {
        return Err(state::fail("marks: gift is closed"));
    }
    Ok(gift)
}

fn symbol_of(asset: &[u8; 32]) -> Result<&str, pinocchio::program_error::ProgramError> {
    let len = asset[0] as usize;
    if len == 0 || len > 31 {
        return Err(state::fail("marks: unknown market"));
    }
    core::str::from_utf8(&asset[1..1 + len]).map_err(|_| state::fail("marks: unknown market"))
}

const SLICE_NOTE: usize = 95;

fn portion_u(total: u64, part: u64, equity: u64) -> u64 {
    if part >= equity {
        return total;
    }
    ((total as u128) * (part as u128) / (equity as u128)) as u64
}

fn portion_i(total: i64, part: u64, equity: u64) -> i64 {
    if part >= equity {
        return total;
    }
    ((total as i128) * (part as i128) / (equity as i128)) as i64
}

/// The gifted slice keeps the entry. A full slice takes the collateral and the debt with it.
fn carve(book: &Book, part: u64, equity: u64) -> Result<Book, pinocchio::program_error::ProgramError> {
    let mut slice = empty_book(0);
    slice.base = portion_i(book.base, part, equity);
    if slice.base == 0 {
        return Err(state::fail("marks: that amount is too small"));
    }
    slice.entry = book.entry;
    if slice.base == book.base {
        slice.collateral = book.collateral;
        slice.debt = book.debt;
    } else {
        slice.collateral = portion_u(book.collateral, part, equity);
        slice.debt = portion_u(book.debt, part, equity);
    }
    Ok(slice)
}

fn write_slice(note: &mut [u8; 128], slice: &Book) {
    note[SLICE_NOTE] = 1;
    write_i64(note, 96, slice.base);
    write_u64(note, 104, slice.entry);
    write_u64(note, 112, slice.collateral);
    write_u64(note, 120, slice.debt);
}

fn read_slice(note: &[u8; 128]) -> Result<Book, pinocchio::program_error::ProgramError> {
    if note[SLICE_NOTE] != 1 {
        return Err(state::fail("marks: no position to gift"));
    }
    let mut slice = empty_book(0);
    slice.base = read_i64(note, 96);
    slice.entry = read_u64(note, 104);
    slice.collateral = read_u64(note, 112);
    slice.debt = read_u64(note, 120);
    if slice.base == 0 {
        return Err(state::fail("marks: no position to gift"));
    }
    Ok(slice)
}

fn restore(book: &mut Book, slice: &Book) -> ProgramResult {
    if book.base == 0 {
        book.base = slice.base;
        book.entry = slice.entry;
        book.collateral = slice.collateral;
        book.debt = slice.debt;
        return Ok(());
    }
    if book.base.signum() != slice.base.signum() {
        return Err(state::fail("marks: close your position on this market first"));
    }
    let old = book.base.unsigned_abs();
    let add = slice.base.unsigned_abs();
    let next = old.checked_add(add).ok_or_else(|| state::fail("marks: overflow"))?;
    let blended = (book.entry as u128)
        .checked_mul(old as u128)
        .and_then(|value| value.checked_add((slice.entry as u128).checked_mul(add as u128)?))
        .and_then(|value| value.checked_div(next as u128))
        .ok_or_else(|| state::fail("marks: overflow"))?;
    book.entry = blended as u64;
    book.base = book.base.checked_add(slice.base).ok_or_else(|| state::fail("marks: overflow"))?;
    book.collateral = book
        .collateral
        .checked_add(slice.collateral)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    book.debt = book.debt.checked_add(slice.debt).ok_or_else(|| state::fail("marks: overflow"))?;
    Ok(())
}

fn loan_gross(amount: u64) -> Result<(u64, u64, u64), pinocchio::program_error::ProgramError> {
    if amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    let fee = platform_fee(amount).ok_or_else(|| state::fail("marks: overflow"))?;
    let gross = amount.checked_add(fee).ok_or_else(|| state::fail("marks: overflow"))?;
    Ok((amount, fee, gross))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> Book {
        empty_book(1)
    }

    #[test]
    fn a_long_borrows_against_collateral_not_a_paper_balance() {
        let mut held = book();
        held.base = 1_000_000;
        held.entry = 100_000_000;
        held.collateral = 20_000_000;
        let equity = equity_of(&held, 100_000_000).unwrap();
        assert_eq!(equity, 20_000_000);
        let gross = 10_000_000 + 100_000;
        assert!(gross > equity as u64 / 2);
        assert!(9_900_000 + 99_000 <= equity as u64 / 2);
    }

    #[test]
    fn reducing_a_winner_asks_the_pool_to_pay() {
        let mut held = book();
        let mut desk = Desk {
            bump: 1,
            cash: 0,
            lent: 0,
            fees: 0,
            bad_debt: 0,
            desk_cash: 0,
            gift_escrow: 0,
            next_gift: 1,
            usdc_mint: [0; 32],
            authority: [0; 32],
        };
        held.base = 1_000_000;
        held.entry = 100_000_000;
        held.collateral = 20_000_000;
        let error = apply_fill(&mut held, &mut desk, false, 1_000_000, 110_000_000);
        assert!(error.is_err());
        desk.cash = 10_000_000;
        apply_fill(&mut held, &mut desk, false, 1_000_000, 110_000_000).unwrap();
        assert_eq!(held.base, 0);
        assert_eq!(held.collateral, 30_000_000);
        assert_eq!(desk.cash, 0);
    }

    #[test]
    fn a_two_hundred_dollar_slice_keeps_the_entry() {
        let mut held = book();
        held.base = 1_000_000;
        held.entry = 100_000_000;
        held.collateral = 500_000_000;
        let equity = equity_of(&held, 100_000_000).unwrap();
        let slice = carve(&held, 200_000_000, equity as u64).unwrap();
        assert_eq!(slice.base, 400_000);
        assert_eq!(slice.entry, 100_000_000);
        assert_eq!(slice.collateral, 200_000_000);
        held.base -= slice.base;
        held.collateral -= slice.collateral;
        let mut note = [0u8; 128];
        write_slice(&mut note, &slice);
        let read = read_slice(&note).unwrap();
        restore(&mut held, &read).unwrap();
        assert_eq!(held.base, 1_000_000);
        assert_eq!(held.collateral, 500_000_000);
        assert_eq!(held.entry, 100_000_000);
    }
}
