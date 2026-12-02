//! Fully paid calls and puts on a perp mark.
//!
//! The buyer pays the premium once. The writer locks the whole width. After
//! expiry anyone settles both sides from the posted mark. Neither side can be
//! asked for more, so the option has no liquidation.

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::sysvars::clock::Clock;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};

use crate::cpi::require_signer;
use crate::rules::{self, option_notional, option_payoff, option_width};
use crate::state;

const TAG_DESK: u8 = 20;
const TAG_OFFER: u8 = 21;
const TAG_POSITION: u8 = 22;

const DESK_SIZE: usize = 16;
const OFFER_SIZE: usize = 128;
const POSITION_SIZE: usize = 128;

const OFFER_OPEN: u8 = 0;
const OFFER_FILLED: u8 = 1;
const OFFER_CANCELLED: u8 = 2;
const POSITION_OPEN: u8 = 0;
const POSITION_SETTLED: u8 = 1;
const ROLE_BUYER: u8 = 0;
const ROLE_WRITER: u8 = 1;
const MARK_MAX_AGE: i64 = 60;

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct OfferParams {
    pub symbol: String,
    pub kind: u8,
    pub side: u8,
    pub strike: u64,
    pub cap: u64,
    pub expiry_days: u32,
    pub micro: u64,
    pub premium: u64,
}

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct OfferIdParams {
    pub offer_id: u64,
}

struct Seat {
    bump: u8,
    cash: u64,
}

struct Offer {
    bump: u8,
    kind: u8,
    side: u8,
    status: u8,
    id: u64,
    maker: [u8; 32],
    strike: u64,
    cap: u64,
    expiry: i64,
    micro: u64,
    premium: u64,
    escrow: u64,
    symbol: [u8; 32],
}

struct Position {
    bump: u8,
    kind: u8,
    role: u8,
    status: u8,
    offer_id: u64,
    strike: u64,
    cap: u64,
    expiry: i64,
    micro: u64,
    cash: u64,
    counterparty: [u8; 32],
    symbol: [u8; 32],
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

fn checked_symbol(symbol: &str) -> Result<&str, pinocchio::program_error::ProgramError> {
    if symbol.is_empty() || symbol.len() > 31 {
        return Err(state::fail("marks: unknown market"));
    }
    if !symbol.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(state::fail("marks: unknown market"));
    }
    Ok(symbol)
}

fn pack_symbol(symbol: &str) -> [u8; 32] {
    let mut packed = [0u8; 32];
    packed[..symbol.len()].copy_from_slice(symbol.as_bytes());
    packed
}

fn unpack_symbol(packed: &[u8; 32]) -> Result<&str, pinocchio::program_error::ProgramError> {
    let end = packed.iter().position(|byte| *byte == 0).unwrap_or(packed.len());
    let text = core::str::from_utf8(&packed[..end]).map_err(|_| state::fail("marks: unknown market"))?;
    checked_symbol(text)
}

fn load_seat(account: &AccountInfo) -> Result<Seat, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < 10 || data[0] != 10 {
        return Ok(Seat { bump: 0, cash: 0 });
    }
    Ok(Seat { bump: data[1], cash: read_u64(&data, 2) })
}

fn save_seat(account: &AccountInfo, seat: &Seat) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < 10 {
        return Err(state::fail("marks: seat is not open"));
    }
    data[0] = 10;
    data[1] = seat.bump;
    write_u64(&mut data, 2, seat.cash);
    Ok(())
}

fn open_seat(
    payer: &AccountInfo,
    trader: &AccountInfo,
    seat: &AccountInfo,
    system: &AccountInfo,
) -> Result<Seat, pinocchio::program_error::ProgramError> {
    let bump = state::open_account(payer, seat, system, &[b"seat", trader.key()], 10)?;
    let mut loaded = load_seat(seat)?;
    if seat.try_borrow_data()?[0] != 10 {
        loaded.bump = bump;
        save_seat(seat, &loaded)?;
    }
    load_seat(seat)
}

fn debit(seat: &mut Seat, amount: u64) -> ProgramResult {
    if amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    if seat.cash < amount {
        return Err(state::fail("marks: the Marks balance is short"));
    }
    seat.cash -= amount;
    Ok(())
}

fn credit(seat: &mut Seat, amount: u64) -> ProgramResult {
    seat.cash = seat.cash.checked_add(amount).ok_or_else(|| state::fail("marks: overflow"))?;
    Ok(())
}

fn load_desk_id(account: &AccountInfo) -> Result<u64, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < DESK_SIZE || data[0] != TAG_DESK {
        return Ok(1);
    }
    Ok(read_u64(&data, 8))
}

fn save_desk_id(account: &AccountInfo, bump: u8, next: u64) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < DESK_SIZE {
        return Err(state::fail("marks: account is not empty"));
    }
    data[0] = TAG_DESK;
    data[1] = bump;
    write_u64(&mut data, 8, next);
    Ok(())
}

fn load_offer(account: &AccountInfo) -> Result<Offer, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < OFFER_SIZE || data[0] != TAG_OFFER {
        return Err(state::fail("marks: offer is not open"));
    }
    Ok(Offer {
        bump: data[1],
        kind: data[2],
        side: data[3],
        status: data[4],
        id: read_u64(&data, 8),
        maker: read_key(&data, 16),
        strike: read_u64(&data, 48),
        cap: read_u64(&data, 56),
        expiry: read_i64(&data, 64),
        micro: read_u64(&data, 72),
        premium: read_u64(&data, 80),
        escrow: read_u64(&data, 88),
        symbol: read_key(&data, 96),
    })
}

fn save_offer(account: &AccountInfo, offer: &Offer) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < OFFER_SIZE {
        return Err(state::fail("marks: offer is not open"));
    }
    data[0] = TAG_OFFER;
    data[1] = offer.bump;
    data[2] = offer.kind;
    data[3] = offer.side;
    data[4] = offer.status;
    write_u64(&mut data, 8, offer.id);
    data[16..48].copy_from_slice(&offer.maker);
    write_u64(&mut data, 48, offer.strike);
    write_u64(&mut data, 56, offer.cap);
    write_i64(&mut data, 64, offer.expiry);
    write_u64(&mut data, 72, offer.micro);
    write_u64(&mut data, 80, offer.premium);
    write_u64(&mut data, 88, offer.escrow);
    data[96..128].copy_from_slice(&offer.symbol);
    Ok(())
}

fn load_position(account: &AccountInfo) -> Result<Position, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < POSITION_SIZE || data[0] != TAG_POSITION {
        return Err(state::fail("marks: option is not open"));
    }
    Ok(Position {
        bump: data[1],
        kind: data[2],
        role: data[3],
        status: data[4],
        offer_id: read_u64(&data, 8),
        strike: read_u64(&data, 16),
        cap: read_u64(&data, 24),
        expiry: read_i64(&data, 32),
        micro: read_u64(&data, 40),
        cash: read_u64(&data, 48),
        counterparty: read_key(&data, 56),
        symbol: read_key(&data, 88),
    })
}

fn save_position(account: &AccountInfo, position: &Position) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < POSITION_SIZE {
        return Err(state::fail("marks: option is not open"));
    }
    data[0] = TAG_POSITION;
    data[1] = position.bump;
    data[2] = position.kind;
    data[3] = position.role;
    data[4] = position.status;
    write_u64(&mut data, 8, position.offer_id);
    write_u64(&mut data, 16, position.strike);
    write_u64(&mut data, 24, position.cap);
    write_i64(&mut data, 32, position.expiry);
    write_u64(&mut data, 40, position.micro);
    write_u64(&mut data, 48, position.cash);
    data[56..88].copy_from_slice(&position.counterparty);
    data[88..120].copy_from_slice(&position.symbol);
    Ok(())
}

fn terms(kind: u8, strike: u64, cap: u64, premium: u64, micro: u64) -> Result<u64, pinocchio::program_error::ProgramError> {
    if kind > 1 {
        return Err(state::fail("marks: unknown option"));
    }
    let width = option_width(kind == 0, strike, cap).ok_or_else(|| state::fail("marks: the width is zero"))?;
    if premium == 0 || premium > width || option_notional(premium, micro).is_none() {
        return Err(state::fail("marks: premium is above the width"));
    }
    Ok(width)
}

fn escrow_of(buy: bool, width: u64, premium: u64, micro: u64) -> Result<u64, pinocchio::program_error::ProgramError> {
    option_notional(if buy { premium } else { width }, micro).ok_or_else(|| state::fail("marks: size is zero"))
}

/// 0 trader, 1 seat, 2 offer, 3 option desk, 4 system.
#[inline(never)]
pub(crate) fn offer(accounts: &[AccountInfo], params: &OfferParams) -> ProgramResult {
    let [trader, seat_account, offer_account, desk_account, system] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(trader, "trader")?;
    let symbol = checked_symbol(&params.symbol)?;
    if params.side > 1 {
        return Err(state::fail("marks: unknown option"));
    }
    if !(rules::MIN_GIFT_DAYS..=rules::MAX_GIFT_DAYS).contains(&params.expiry_days) {
        return Err(state::fail("marks: expiry must be 1 to 90 days"));
    }
    let width = terms(params.kind, params.strike, params.cap, params.premium, params.micro)?;
    let escrow = escrow_of(params.side == 0, width, params.premium, params.micro)?;
    state::require_key(desk_account, &state::derive(&[b"option-desk"]).0, "marks: option desk mismatch")?;
    let bump = state::open_account(trader, desk_account, system, &[b"option-desk"], DESK_SIZE)?;
    let id = load_desk_id(desk_account)?;
    let next = id.checked_add(1).ok_or_else(|| state::fail("marks: overflow"))?;
    state::require_key(
        offer_account,
        &state::derive(&[b"offer", &id.to_le_bytes()]).0,
        "marks: offer account mismatch",
    )?;
    let offer_bump = state::open_account(trader, offer_account, system, &[b"offer", &id.to_le_bytes()], OFFER_SIZE)?;
    let mut seat = open_seat(trader, trader, seat_account, system)?;
    debit(&mut seat, escrow)?;
    let now = Clock::get()?.unix_timestamp;
    let expiry = now
        .checked_add(i64::from(params.expiry_days).saturating_mul(rules::DAY_SECONDS))
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_offer(
        offer_account,
        &Offer {
            bump: offer_bump,
            kind: params.kind,
            side: params.side,
            status: OFFER_OPEN,
            id,
            maker: *trader.key(),
            strike: params.strike,
            cap: params.cap,
            expiry,
            micro: params.micro,
            premium: params.premium,
            escrow,
            symbol: pack_symbol(symbol),
        },
    )?;
    save_seat(seat_account, &seat)?;
    save_desk_id(desk_account, bump, next)?;
    msg!("marks: option offered");
    Ok(())
}

/// 0 maker, 1 seat, 2 offer.
#[inline(never)]
pub(crate) fn cancel_offer(accounts: &[AccountInfo], params: &OfferIdParams) -> ProgramResult {
    let [maker, seat_account, offer_account] = accounts else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(maker, "maker")?;
    state::require_key(
        offer_account,
        &state::derive(&[b"offer", &params.offer_id.to_le_bytes()]).0,
        "marks: offer account mismatch",
    )?;
    state::require_key(seat_account, &state::derive(&[b"seat", maker.key()]).0, "marks: seat account mismatch")?;
    let mut offer = load_offer(offer_account)?;
    if offer.status != OFFER_OPEN || offer.maker != *maker.key() || offer.id != params.offer_id {
        return Err(state::fail("marks: offer is not open"));
    }
    let mut seat = load_seat(seat_account)?;
    credit(&mut seat, offer.escrow)?;
    offer.escrow = 0;
    offer.status = OFFER_CANCELLED;
    save_offer(offer_account, &offer)?;
    save_seat(seat_account, &seat)?;
    msg!("marks: option offer cancelled");
    Ok(())
}

/// 0 taker, 1 maker, 2 taker seat, 3 maker seat, 4 offer, 5 taker position, 6 maker position, 7 system.
#[inline(never)]
pub(crate) fn take(accounts: &[AccountInfo], params: &OfferIdParams) -> ProgramResult {
    let [taker, maker, taker_seat_account, maker_seat_account, offer_account, taker_position, maker_position, system] =
        accounts
    else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(taker, "taker")?;
    if taker.key() == maker.key() {
        return Err(state::fail("marks: take this from another wallet"));
    }
    state::require_key(
        offer_account,
        &state::derive(&[b"offer", &params.offer_id.to_le_bytes()]).0,
        "marks: offer account mismatch",
    )?;
    let mut offer = load_offer(offer_account)?;
    if offer.status != OFFER_OPEN || offer.id != params.offer_id || offer.maker != *maker.key() {
        return Err(state::fail("marks: offer is not open"));
    }
    let width = option_width(offer.kind == 0, offer.strike, offer.cap).ok_or_else(|| state::fail("marks: the width is zero"))?;
    let premium = option_notional(offer.premium, offer.micro).ok_or_else(|| state::fail("marks: size is zero"))?;
    let locked = option_notional(width, offer.micro).ok_or_else(|| state::fail("marks: size is zero"))?;
    let mut taker_seat = open_seat(taker, taker, taker_seat_account, system)?;
    let mut maker_seat = open_seat(taker, maker, maker_seat_account, system)?;
    let (buyer, writer, buyer_cash, writer_cash) = if offer.side == 0 {
        credit(&mut taker_seat, offer.escrow)?;
        debit(&mut taker_seat, locked)?;
        (maker, taker, premium, locked)
    } else {
        debit(&mut taker_seat, premium)?;
        credit(&mut maker_seat, premium)?;
        (taker, maker, premium, locked)
    };
    let id_bytes = params.offer_id.to_le_bytes();
    let taker_bump = state::open_account(taker, taker_position, system, &[b"option", taker.key(), &id_bytes], POSITION_SIZE)?;
    let maker_bump = state::open_account(taker, maker_position, system, &[b"option", maker.key(), &id_bytes], POSITION_SIZE)?;
    let (taker_role, taker_cash, taker_other, maker_role, maker_cash, maker_other, taker_bump_saved, maker_bump_saved) =
        if buyer.key() == taker.key() {
            (ROLE_BUYER, buyer_cash, *writer.key(), ROLE_WRITER, writer_cash, *buyer.key(), taker_bump, maker_bump)
        } else {
            (ROLE_WRITER, writer_cash, *buyer.key(), ROLE_BUYER, buyer_cash, *writer.key(), taker_bump, maker_bump)
        };
    write_position(taker_position, taker_bump_saved, &offer, taker_role, taker_cash, taker_other)?;
    write_position(maker_position, maker_bump_saved, &offer, maker_role, maker_cash, maker_other)?;
    offer.status = OFFER_FILLED;
    offer.escrow = 0;
    save_offer(offer_account, &offer)?;
    save_seat(taker_seat_account, &taker_seat)?;
    save_seat(maker_seat_account, &maker_seat)?;
    msg!("marks: option taken");
    Ok(())
}

fn write_position(
    account: &AccountInfo,
    bump: u8,
    offer: &Offer,
    role: u8,
    cash: u64,
    counterparty: [u8; 32],
) -> ProgramResult {
    if account.try_borrow_data()?[0] == TAG_POSITION {
        return Err(state::fail("marks: option is already open"));
    }
    save_position(
        account,
        &Position {
            bump,
            kind: offer.kind,
            role,
            status: POSITION_OPEN,
            offer_id: offer.id,
            strike: offer.strike,
            cap: offer.cap,
            expiry: offer.expiry,
            micro: offer.micro,
            cash,
            counterparty,
            symbol: offer.symbol,
        },
    )
}

/// 0 settler, 1 buyer seat, 2 writer seat, 3 buyer position, 4 writer position, 5 mark.
#[inline(never)]
pub(crate) fn settle(accounts: &[AccountInfo], params: &OfferIdParams) -> ProgramResult {
    let [settler, buyer_seat_account, writer_seat_account, buyer_account, writer_account, mark_account] = accounts
    else {
        return Err(state::fail("marks: invalid account count"));
    };
    require_signer(settler, "settler")?;
    let buyer = load_position(buyer_account)?;
    let writer = load_position(writer_account)?;
    if buyer.role != ROLE_BUYER || writer.role != ROLE_WRITER {
        return Err(state::fail("marks: option is not open"));
    }
    if buyer.status != POSITION_OPEN || writer.status != POSITION_OPEN {
        return Err(state::fail("marks: option is not open"));
    }
    if buyer.offer_id != params.offer_id || writer.offer_id != params.offer_id {
        return Err(state::fail("marks: offer account mismatch"));
    }
    let id_bytes = params.offer_id.to_le_bytes();
    state::require_key(
        buyer_account,
        &state::derive(&[b"option", &writer.counterparty, &id_bytes]).0,
        "marks: option account mismatch",
    )?;
    state::require_key(
        writer_account,
        &state::derive(&[b"option", &buyer.counterparty, &id_bytes]).0,
        "marks: option account mismatch",
    )?;
    state::require_key(
        buyer_seat_account,
        &state::derive(&[b"seat", &writer.counterparty]).0,
        "marks: seat account mismatch",
    )?;
    state::require_key(
        writer_seat_account,
        &state::derive(&[b"seat", &buyer.counterparty]).0,
        "marks: seat account mismatch",
    )?;
    let now = Clock::get()?.unix_timestamp;
    if now < buyer.expiry {
        return Err(state::fail("marks: the option has not expired"));
    }
    let symbol = unpack_symbol(&buyer.symbol)?;
    let mut hasher = sha2::Sha256::new();
    use sha2::Digest;
    hasher.update(symbol.as_bytes());
    let hash: [u8; 32] = hasher.finalize().into();
    state::require_key(mark_account, &state::derive(&[b"mark", &hash]).0, "marks: mark account mismatch")?;
    let mark = fresh_mark(mark_account)?;
    let payoff = option_payoff(buyer.kind == 0, mark, buyer.strike, buyer.cap, buyer.micro)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    let locked = writer.cash;
    if payoff > locked {
        return Err(state::fail("marks: overflow"));
    }
    let mut buyer_seat = load_seat(buyer_seat_account)?;
    let mut writer_seat = load_seat(writer_seat_account)?;
    credit(&mut buyer_seat, payoff)?;
    credit(&mut writer_seat, locked - payoff)?;
    let mut buyer = buyer;
    let mut writer = writer;
    buyer.status = POSITION_SETTLED;
    writer.status = POSITION_SETTLED;
    buyer.cash = 0;
    writer.cash = 0;
    buyer.micro = 0;
    writer.micro = 0;
    save_position(buyer_account, &buyer)?;
    save_position(writer_account, &writer)?;
    save_seat(buyer_seat_account, &buyer_seat)?;
    save_seat(writer_seat_account, &writer_seat)?;
    msg!("marks: option settled");
    Ok(())
}

fn fresh_mark(account: &AccountInfo) -> Result<u64, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < 18 || data[0] != 12 {
        return Err(state::fail("marks: the mark is stale"));
    }
    let quote = read_u64(&data, 2);
    let updated = read_i64(&data, 10);
    let now = Clock::get()?.unix_timestamp;
    if quote == 0 || now.saturating_sub(updated) > MARK_MAX_AGE {
        return Err(state::fail("marks: the mark is stale"));
    }
    Ok(quote)
}
