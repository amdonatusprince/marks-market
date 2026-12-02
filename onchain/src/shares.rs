//! A stock holding on the Marks ledger.
//!
//! CoinGecko publishes the dollar price. The desk authority posts it with
//! `ledger_mark`. A buy spends USDC from the seat and credits share units.
//! A sell pays the seat from the share desk at the last posted price.

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::sysvars::clock::Clock;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};

use crate::cpi::require_signer;
use crate::ledger::{self, MARK_SIZE, SEAT_SIZE, TAG_MARK, TAG_SEAT};
use crate::rules;
use crate::state;

pub const TAG_SHARE_DESK: u8 = 13;
pub const TAG_HOLDING: u8 = 14;
pub const SHARE_DESK_SIZE: usize = 10;
pub const HOLDING_SIZE: usize = 18;

const MARK_MAX_AGE: i64 = 60;

#[derive(Debug, Clone, BorshDeserialize, BorshSerialize)]
pub struct ShareParams {
    pub symbol: String,
    pub amount: u64,
}

struct ShareDesk {
    bump: u8,
    cash: u64,
}

struct Holding {
    bump: u8,
    units: u64,
    locked: u64,
}

struct Loan {
    bump: u8,
    units: u64,
    debt: u64,
}

const TAG_SHARE_LOAN: u8 = 15;
const LOAN_SIZE: usize = 18;

struct Posted {
    quote: u64,
    updated: i64,
}

pub fn buy(accounts: &[AccountInfo], params: &ShareParams) -> ProgramResult {
    let [trader, seat, share_desk, holding, mark, system, ..] = accounts else {
        return Err(state::fail("marks: missing accounts"));
    };
    require_signer(trader, "trader")?;
    let symbol = ledger::checked_symbol(&params.symbol)?;
    require_mark(mark, symbol)?;
    let price = posted_price(mark, true)?;
    let units = rules::share_units(params.amount, price)
        .ok_or_else(|| state::fail("marks: that amount buys no shares"))?;
    let cost = rules::share_cost(units, price).ok_or_else(|| state::fail("marks: overflow"))?;

    let mut cash = open_seat(trader, trader, seat, system)?;
    if cash < cost {
        return Err(state::fail("marks: the Marks balance is short"));
    }
    cash -= cost;
    save_seat(seat, cash)?;

    let mut desk = open_share_desk(trader, share_desk, system)?;
    desk.cash = desk
        .cash
        .checked_add(cost)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_share_desk(share_desk, &desk)?;

    let mut position = open_holding(trader, trader, symbol, holding, system)?;
    position.units = position
        .units
        .checked_add(units)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_holding(holding, &position)?;
    msg!("marks: stock bought");
    Ok(())
}

pub fn sell(accounts: &[AccountInfo], params: &ShareParams) -> ProgramResult {
    let [trader, seat, share_desk, holding, mark, system, ..] = accounts else {
        return Err(state::fail("marks: missing accounts"));
    };
    require_signer(trader, "trader")?;
    let symbol = ledger::checked_symbol(&params.symbol)?;
    if params.amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    require_mark(mark, symbol)?;
    let price = posted_price(mark, false)?;
    let paid = rules::share_cost(params.amount, price)
        .ok_or_else(|| state::fail("marks: that sale pays nothing"))?;

    let mut position = open_holding(trader, trader, symbol, holding, system)?;
    let free = position
        .units
        .checked_sub(position.locked)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    if params.amount > free {
        return Err(state::fail("marks: those units are not free"));
    }
    position.units -= params.amount;

    let mut desk = open_share_desk(trader, share_desk, system)?;
    if desk.cash < paid {
        return Err(state::fail("marks: the share desk cannot pay this sale"));
    }
    desk.cash -= paid;
    save_share_desk(share_desk, &desk)?;
    save_holding(holding, &position)?;

    let mut cash = open_seat(trader, trader, seat, system)?;
    cash = cash
        .checked_add(paid)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_seat(seat, cash)?;
    msg!("marks: stock sold");
    Ok(())
}

/// 0 trader, 1 pool desk, 2 seat, 3 holding, 4 loan, 5 mark, 6 system.
pub fn borrow(accounts: &[AccountInfo], params: &ShareParams) -> ProgramResult {
    let [trader, pool, seat, holding, loan_account, mark, system, ..] = accounts else {
        return Err(state::fail("marks: missing accounts"));
    };
    require_signer(trader, "trader")?;
    state::require_key(pool, &state::derive(&[b"desk"]).0, "marks: desk account mismatch")?;
    let symbol = ledger::checked_symbol(&params.symbol)?;
    require_mark(mark, symbol)?;
    let price = posted_price(mark, true)?;
    let (principal, fee, gross) = loan_gross(params.amount)?;
    let mut position = open_holding(trader, trader, symbol, holding, system)?;
    let mut loan = open_loan(trader, trader, symbol, loan_account, system)?;
    let debt = loan
        .debt
        .checked_add(gross)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    let covered = rules::units_covering(debt, price).ok_or_else(|| state::fail("marks: overflow"))?;
    let extra = covered.saturating_sub(loan.units);
    let free = position
        .units
        .checked_sub(position.locked)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    if extra > free {
        return Err(state::fail("marks: not enough free shares"));
    }
    let mut desk = state::load_desk(pool)?;
    if desk.cash < principal {
        return Err(state::fail("marks: the pool is empty"));
    }
    desk.cash -= principal;
    desk.lent = desk
        .lent
        .checked_add(gross)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    desk.fees = desk
        .fees
        .checked_add(fee)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    let mut cash = open_seat(trader, trader, seat, system)?;
    cash = cash
        .checked_add(principal)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    position.locked = position
        .locked
        .checked_add(extra)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    loan.units = loan
        .units
        .checked_add(extra)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    loan.debt = debt;
    save_holding(holding, &position)?;
    save_loan(loan_account, &loan)?;
    save_seat(seat, cash)?;
    state::save_desk(pool, &desk)?;
    msg!("marks: stock loan opened");
    Ok(())
}

/// 0 trader, 1 pool desk, 2 seat, 3 holding, 4 loan.
pub fn repay(accounts: &[AccountInfo], params: &ShareParams) -> ProgramResult {
    let [trader, pool, seat, holding, loan_account, ..] = accounts else {
        return Err(state::fail("marks: missing accounts"));
    };
    require_signer(trader, "trader")?;
    state::require_key(pool, &state::derive(&[b"desk"]).0, "marks: desk account mismatch")?;
    state::require_key(
        seat,
        &state::derive(&[b"seat", trader.key()]).0,
        "marks: seat account mismatch",
    )?;
    let symbol = ledger::checked_symbol(&params.symbol)?;
    if params.amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    require_holding(holding, trader.key(), symbol)?;
    require_loan(loan_account, trader.key(), symbol)?;
    let mut position = load_holding(holding)?;
    let mut loan = load_loan(loan_account)?;
    if params.amount > loan.debt {
        return Err(state::fail("marks: that is more than the loan"));
    }
    let mut cash = load_seat_cash(seat)?;
    if cash < params.amount {
        return Err(state::fail("marks: the Marks balance is short"));
    }
    cash -= params.amount;
    let unlock = if params.amount == loan.debt {
        loan.units
    } else {
        u64::try_from((loan.units as u128) * (params.amount as u128) / (loan.debt as u128))
            .map_err(|_| state::fail("marks: overflow"))?
    };
    if unlock > position.locked || unlock > loan.units {
        return Err(state::fail("marks: overflow"));
    }
    position.locked -= unlock;
    loan.units -= unlock;
    loan.debt -= params.amount;
    let mut desk = state::load_desk(pool)?;
    desk.cash = desk
        .cash
        .checked_add(params.amount)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    desk.lent = desk.lent.saturating_sub(params.amount);
    save_holding(holding, &position)?;
    save_loan(loan_account, &loan)?;
    save_seat(seat, cash)?;
    state::save_desk(pool, &desk)?;
    msg!("marks: stock loan repaid");
    Ok(())
}

/// Lock free units for a stock gift. Returns the USDC fee.
pub(crate) fn lock_for_gift(
    payer: &AccountInfo,
    trader: &AccountInfo,
    holding: &AccountInfo,
    system: &AccountInfo,
    symbol: &str,
    units: u64,
    mark: &AccountInfo,
) -> Result<u64, pinocchio::program_error::ProgramError> {
    let symbol = ledger::checked_symbol(symbol)?;
    if units == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    require_mark(mark, symbol)?;
    let price = posted_price(mark, true)?;
    let value = rules::share_cost(units, price).ok_or_else(|| state::fail("marks: that gift pays nothing"))?;
    let fee = rules::platform_fee(value).ok_or_else(|| state::fail("marks: overflow"))?;
    let mut position = open_holding(payer, trader, symbol, holding, system)?;
    let free = position
        .units
        .checked_sub(position.locked)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    if units > free {
        return Err(state::fail("marks: those units are not free"));
    }
    position.locked = position
        .locked
        .checked_add(units)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_holding(holding, &position)?;
    Ok(fee)
}

pub(crate) fn release_gift(
    trader: &AccountInfo,
    holding: &AccountInfo,
    symbol: &str,
    units: u64,
) -> ProgramResult {
    let symbol = ledger::checked_symbol(symbol)?;
    require_holding(holding, trader.key(), symbol)?;
    let mut position = load_holding(holding)?;
    if units > position.locked {
        return Err(state::fail("marks: those units are not free"));
    }
    position.locked -= units;
    save_holding(holding, &position)
}

pub(crate) fn deliver_gift(
    payer: &AccountInfo,
    sender: &[u8; 32],
    sender_holding: &AccountInfo,
    recipient: &AccountInfo,
    recipient_holding: &AccountInfo,
    system: &AccountInfo,
    symbol: &str,
    units: u64,
) -> ProgramResult {
    let symbol = ledger::checked_symbol(symbol)?;
    require_holding(sender_holding, sender, symbol)?;
    if sender_holding.key() == recipient_holding.key() {
        let mut position = load_holding(sender_holding)?;
        if units > position.locked {
            return Err(state::fail("marks: those units are not free"));
        }
        position.locked -= units;
        return save_holding(sender_holding, &position);
    }
    let mut source = load_holding(sender_holding)?;
    if units > source.units || units > source.locked {
        return Err(state::fail("marks: those units are not free"));
    }
    source.units -= units;
    source.locked -= units;
    save_holding(sender_holding, &source)?;
    let mut dest = open_holding(payer, recipient, symbol, recipient_holding, system)?;
    dest.units = dest
        .units
        .checked_add(units)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    save_holding(recipient_holding, &dest)
}

fn require_mark(account: &AccountInfo, symbol: &str) -> ProgramResult {
    let hash = ledger::symbol_hash(symbol);
    state::require_key(
        account,
        &state::derive(&[b"mark", &hash]).0,
        "marks: unexpected mark",
    )
}

fn posted_price(account: &AccountInfo, fresh: bool) -> Result<u64, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < MARK_SIZE || data[0] != TAG_MARK {
        return Err(state::fail("marks: the stock price is not posted"));
    }
    let posted = Posted {
        quote: read_u64(&data, 2),
        updated: read_i64(&data, 10),
    };
    drop(data);
    if posted.quote == 0 {
        return Err(state::fail("marks: the stock price is not posted"));
    }
    if fresh {
        let now = Clock::get()?.unix_timestamp;
        if now.saturating_sub(posted.updated) > MARK_MAX_AGE {
            return Err(state::fail("marks: the stock price is stale"));
        }
    }
    Ok(posted.quote)
}

fn open_seat(
    payer: &AccountInfo,
    trader: &AccountInfo,
    seat: &AccountInfo,
    system: &AccountInfo,
) -> Result<u64, pinocchio::program_error::ProgramError> {
    let bump = state::open_account(payer, seat, system, &[b"seat", trader.key()], SEAT_SIZE)?;
    let data = seat.try_borrow_data()?;
    if data.len() >= SEAT_SIZE && data[0] == TAG_SEAT {
        return Ok(read_u64(&data, 2));
    }
    drop(data);
    save_seat_bump(seat, bump, 0)?;
    Ok(0)
}

fn open_share_desk(
    payer: &AccountInfo,
    account: &AccountInfo,
    system: &AccountInfo,
) -> Result<ShareDesk, pinocchio::program_error::ProgramError> {
    let bump = state::open_account(payer, account, system, &[b"share-desk"], SHARE_DESK_SIZE)?;
    let data = account.try_borrow_data()?;
    if data.len() >= SHARE_DESK_SIZE && data[0] == TAG_SHARE_DESK {
        return Ok(ShareDesk {
            bump: data[1],
            cash: read_u64(&data, 2),
        });
    }
    drop(data);
    let desk = ShareDesk { bump, cash: 0 };
    save_share_desk(account, &desk)?;
    Ok(desk)
}

fn open_holding(
    payer: &AccountInfo,
    trader: &AccountInfo,
    symbol: &str,
    account: &AccountInfo,
    system: &AccountInfo,
) -> Result<Holding, pinocchio::program_error::ProgramError> {
    let hash = ledger::symbol_hash(symbol);
    let bump = state::open_account(
        payer,
        account,
        system,
        &[b"holding", trader.key(), &hash],
        HOLDING_SIZE,
    )?;
    let data = account.try_borrow_data()?;
    if data.len() >= HOLDING_SIZE && data[0] == TAG_HOLDING {
        return Ok(Holding {
            bump: data[1],
            units: read_u64(&data, 2),
            locked: read_u64(&data, 10),
        });
    }
    drop(data);
    let holding = Holding {
        bump,
        units: 0,
        locked: 0,
    };
    save_holding(account, &holding)?;
    Ok(holding)
}

fn save_seat(account: &AccountInfo, cash: u64) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < SEAT_SIZE || data[0] != TAG_SEAT {
        return Err(state::fail("marks: seat is not open"));
    }
    write_u64(&mut data, 2, cash);
    Ok(())
}

fn save_seat_bump(account: &AccountInfo, bump: u8, cash: u64) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < SEAT_SIZE {
        return Err(state::fail("marks: seat is not open"));
    }
    data[0] = TAG_SEAT;
    data[1] = bump;
    write_u64(&mut data, 2, cash);
    Ok(())
}

fn save_share_desk(account: &AccountInfo, desk: &ShareDesk) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < SHARE_DESK_SIZE {
        return Err(state::fail("marks: the share desk is not open"));
    }
    data[0] = TAG_SHARE_DESK;
    data[1] = desk.bump;
    write_u64(&mut data, 2, desk.cash);
    Ok(())
}

fn loan_gross(amount: u64) -> Result<(u64, u64, u64), pinocchio::program_error::ProgramError> {
    if amount == 0 {
        return Err(state::fail("marks: size is zero"));
    }
    let fee = rules::platform_fee(amount).ok_or_else(|| state::fail("marks: overflow"))?;
    let gross = amount
        .checked_add(fee)
        .ok_or_else(|| state::fail("marks: overflow"))?;
    Ok((amount, fee, gross))
}

fn require_holding(account: &AccountInfo, trader: &[u8; 32], symbol: &str) -> ProgramResult {
    let hash = ledger::symbol_hash(symbol);
    state::require_key(
        account,
        &state::derive(&[b"holding", trader, &hash]).0,
        "marks: unexpected holding",
    )
}

fn require_loan(account: &AccountInfo, trader: &[u8; 32], symbol: &str) -> ProgramResult {
    let hash = ledger::symbol_hash(symbol);
    state::require_key(
        account,
        &state::derive(&[b"share-loan", trader, &hash]).0,
        "marks: unexpected loan",
    )
}

fn load_holding(account: &AccountInfo) -> Result<Holding, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < HOLDING_SIZE || data[0] != TAG_HOLDING {
        return Err(state::fail("marks: the holding is not open"));
    }
    Ok(Holding {
        bump: data[1],
        units: read_u64(&data, 2),
        locked: read_u64(&data, 10),
    })
}

fn load_seat_cash(account: &AccountInfo) -> Result<u64, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < SEAT_SIZE || data[0] != TAG_SEAT {
        return Err(state::fail("marks: seat is not open"));
    }
    Ok(read_u64(&data, 2))
}

fn open_loan(
    payer: &AccountInfo,
    trader: &AccountInfo,
    symbol: &str,
    account: &AccountInfo,
    system: &AccountInfo,
) -> Result<Loan, pinocchio::program_error::ProgramError> {
    let hash = ledger::symbol_hash(symbol);
    let bump = state::open_account(
        payer,
        account,
        system,
        &[b"share-loan", trader.key(), &hash],
        LOAN_SIZE,
    )?;
    let data = account.try_borrow_data()?;
    if data.len() >= LOAN_SIZE && data[0] == TAG_SHARE_LOAN {
        return Ok(Loan {
            bump: data[1],
            units: read_u64(&data, 2),
            debt: read_u64(&data, 10),
        });
    }
    drop(data);
    let loan = Loan {
        bump,
        units: 0,
        debt: 0,
    };
    save_loan(account, &loan)?;
    Ok(loan)
}

fn load_loan(account: &AccountInfo) -> Result<Loan, pinocchio::program_error::ProgramError> {
    let data = account.try_borrow_data()?;
    if data.len() < LOAN_SIZE || data[0] != TAG_SHARE_LOAN {
        return Err(state::fail("marks: the loan is not open"));
    }
    Ok(Loan {
        bump: data[1],
        units: read_u64(&data, 2),
        debt: read_u64(&data, 10),
    })
}

fn save_loan(account: &AccountInfo, loan: &Loan) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < LOAN_SIZE {
        return Err(state::fail("marks: the loan is not open"));
    }
    data[0] = TAG_SHARE_LOAN;
    data[1] = loan.bump;
    write_u64(&mut data, 2, loan.units);
    write_u64(&mut data, 10, loan.debt);
    Ok(())
}

fn save_holding(account: &AccountInfo, holding: &Holding) -> ProgramResult {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < HOLDING_SIZE {
        return Err(state::fail("marks: the holding is not open"));
    }
    data[0] = TAG_HOLDING;
    data[1] = holding.bump;
    write_u64(&mut data, 2, holding.units);
    write_u64(&mut data, 10, holding.locked);
    Ok(())
}

fn read_u64(data: &[u8], at: usize) -> u64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(bytes)
}

fn read_i64(data: &[u8], at: usize) -> i64 {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(bytes)
}

fn write_u64(data: &mut [u8], at: usize, value: u64) {
    data[at..at + 8].copy_from_slice(&value.to_le_bytes());
}
