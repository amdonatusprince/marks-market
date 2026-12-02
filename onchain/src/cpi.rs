use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg};
use solana_pubkey::Pubkey as SolanaPubkey;

pub(crate) fn check_program_id(
    account: &AccountInfo,
    expected: &SolanaPubkey,
    label: &'static str,
) -> ProgramResult {
    if SolanaPubkey::new_from_array(*account.key()) != *expected {
        msg!(&format!("marks: {label} program id mismatch"));
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}

pub(crate) fn require_signer(account: &AccountInfo, label: &'static str) -> ProgramResult {
    if account.is_signer() {
        return Ok(());
    }
    msg!(&format!("marks: {label} must sign"));
    Err(ProgramError::MissingRequiredSignature)
}
