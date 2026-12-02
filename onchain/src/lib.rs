//! Marks on Solana. Phoenix publishes the mark. This program keeps the USDC
//! seat, the perp position, the loan and the gift, and a gift is claimed later.

#![allow(unexpected_cfgs)]

mod cpi;
mod defined;
mod ed25519;
mod ledger;
mod rules;
mod shares;
mod state;

use borsh::BorshDeserialize;
use phoenix_rise::ix::constants::compute_discriminant;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, msg};
#[cfg(target_os = "solana")]
use pinocchio::entrypoint;

pinocchio_pubkey::declare_id!("3cwFSaMtqNWy3SvjePvQT3JR4XAkALn2HhZswvC6Guwh");

#[cfg(target_os = "solana")]
entrypoint!(process_instruction);

enum DeskInstruction {
    LedgerDeposit,
    LedgerWithdraw,
    LedgerMark,
    LedgerCommit,
    LedgerSupply,
    LedgerTrade,
    LedgerBorrow,
    LedgerRepay,
    LedgerGift,
    LedgerClaim,
    LedgerCancel,
    LedgerRefund,
    LedgerOffer,
    LedgerCancelOffer,
    LedgerTake,
    LedgerSettleOption,
    LedgerBuyShares,
    LedgerSellShares,
    LedgerBorrowShares,
    LedgerRepayShares,
}

impl DeskInstruction {
    fn from_tag(tag: &[u8]) -> Option<Self> {
        if tag == compute_discriminant("global:ledger_deposit") {
            return Some(Self::LedgerDeposit);
        }
        if tag == compute_discriminant("global:ledger_withdraw") {
            return Some(Self::LedgerWithdraw);
        }
        if tag == compute_discriminant("global:ledger_mark") {
            return Some(Self::LedgerMark);
        }
        if tag == compute_discriminant("global:ledger_commit") {
            return Some(Self::LedgerCommit);
        }
        if tag == compute_discriminant("global:ledger_supply") {
            return Some(Self::LedgerSupply);
        }
        if tag == compute_discriminant("global:ledger_trade") {
            return Some(Self::LedgerTrade);
        }
        if tag == compute_discriminant("global:ledger_borrow") {
            return Some(Self::LedgerBorrow);
        }
        if tag == compute_discriminant("global:ledger_repay") {
            return Some(Self::LedgerRepay);
        }
        if tag == compute_discriminant("global:ledger_gift") {
            return Some(Self::LedgerGift);
        }
        if tag == compute_discriminant("global:ledger_claim") {
            return Some(Self::LedgerClaim);
        }
        if tag == compute_discriminant("global:ledger_cancel") {
            return Some(Self::LedgerCancel);
        }
        if tag == compute_discriminant("global:ledger_refund") {
            return Some(Self::LedgerRefund);
        }
        if tag == compute_discriminant("global:ledger_offer") {
            return Some(Self::LedgerOffer);
        }
        if tag == compute_discriminant("global:ledger_cancel_offer") {
            return Some(Self::LedgerCancelOffer);
        }
        if tag == compute_discriminant("global:ledger_take") {
            return Some(Self::LedgerTake);
        }
        if tag == compute_discriminant("global:ledger_settle_option") {
            return Some(Self::LedgerSettleOption);
        }
        if tag == compute_discriminant("global:ledger_buy_shares") {
            return Some(Self::LedgerBuyShares);
        }
        if tag == compute_discriminant("global:ledger_sell_shares") {
            return Some(Self::LedgerSellShares);
        }
        if tag == compute_discriminant("global:ledger_borrow_shares") {
            return Some(Self::LedgerBorrowShares);
        }
        if tag == compute_discriminant("global:ledger_repay_shares") {
            return Some(Self::LedgerRepayShares);
        }
        None
    }
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if instruction_data.len() < 8 {
        msg!("marks: missing instruction discriminator");
        return Err(ProgramError::InvalidInstructionData);
    }

    let (tag, data) = instruction_data.split_at(8);
    let instruction = DeskInstruction::from_tag(tag).ok_or_else(|| {
        msg!("marks: unknown instruction");
        ProgramError::InvalidInstructionData
    })?;

    match instruction {
        DeskInstruction::LedgerDeposit => {
            let params = parse_params::<ledger::AmountParams>(data)?;
            ledger::deposit(accounts, &params)
        }
        DeskInstruction::LedgerWithdraw => {
            let params = parse_params::<ledger::AmountParams>(data)?;
            ledger::withdraw(accounts, &params)
        }
        DeskInstruction::LedgerMark => {
            let params = parse_params::<ledger::MarkParams>(data)?;
            ledger::post_mark(accounts, &params)
        }
        DeskInstruction::LedgerCommit => {
            let params = parse_params::<ledger::CommitParams>(data)?;
            ledger::commit(accounts, &params)
        }
        DeskInstruction::LedgerSupply => {
            let params = parse_params::<ledger::AmountParams>(data)?;
            ledger::supply(accounts, &params)
        }
        DeskInstruction::LedgerTrade => {
            let params = parse_params::<ledger::TradeParams>(data)?;
            ledger::trade(accounts, &params)
        }
        DeskInstruction::LedgerBorrow => {
            let params = parse_params::<ledger::BorrowParams>(data)?;
            ledger::borrow(accounts, &params)
        }
        DeskInstruction::LedgerRepay => {
            let params = parse_params::<ledger::BorrowParams>(data)?;
            ledger::repay(accounts, &params)
        }
        DeskInstruction::LedgerGift => {
            let params = parse_params::<ledger::GiftParams>(data)?;
            ledger::create_gift(accounts, &params)
        }
        DeskInstruction::LedgerClaim => {
            let params = parse_params::<ledger::ClaimParams>(data)?;
            ledger::claim_gift(accounts, &params)
        }
        DeskInstruction::LedgerCancel => {
            let params = parse_params::<ledger::ClaimParams>(data)?;
            ledger::cancel_gift(accounts, &params, false)
        }
        DeskInstruction::LedgerRefund => {
            let params = parse_params::<ledger::ClaimParams>(data)?;
            ledger::cancel_gift(accounts, &params, true)
        }
        DeskInstruction::LedgerOffer => {
            let params = parse_params::<defined::OfferParams>(data)?;
            defined::offer(accounts, &params)
        }
        DeskInstruction::LedgerCancelOffer => {
            let params = parse_params::<defined::OfferIdParams>(data)?;
            defined::cancel_offer(accounts, &params)
        }
        DeskInstruction::LedgerTake => {
            let params = parse_params::<defined::OfferIdParams>(data)?;
            defined::take(accounts, &params)
        }
        DeskInstruction::LedgerSettleOption => {
            let params = parse_params::<defined::OfferIdParams>(data)?;
            defined::settle(accounts, &params)
        }
        DeskInstruction::LedgerBuyShares => {
            let params = parse_params::<shares::ShareParams>(data)?;
            shares::buy(accounts, &params)
        }
        DeskInstruction::LedgerSellShares => {
            let params = parse_params::<shares::ShareParams>(data)?;
            shares::sell(accounts, &params)
        }
        DeskInstruction::LedgerBorrowShares => {
            let params = parse_params::<shares::ShareParams>(data)?;
            shares::borrow(accounts, &params)
        }
        DeskInstruction::LedgerRepayShares => {
            let params = parse_params::<shares::ShareParams>(data)?;
            shares::repay(accounts, &params)
        }
    }
}

fn parse_params<T: BorshDeserialize>(data: &[u8]) -> Result<T, ProgramError> {
    T::try_from_slice(data).map_err(|_| {
        msg!("marks: invalid instruction data");
        ProgramError::InvalidInstructionData
    })
}
