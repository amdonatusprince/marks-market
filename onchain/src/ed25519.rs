//! The claim key is checked by the ed25519 program in the previous instruction.
//!
//! Solana already accepted that signature. This program still requires the
//! signed message and public key to be the ones for this gift.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::instructions::Instructions;
use pinocchio::ProgramResult;

use crate::state::fail;

const ED25519: Pubkey = [
    3, 125, 70, 214, 124, 147, 251, 190, 18, 249, 66, 143, 131, 141, 64, 255, 5, 112, 116, 73, 39,
    244, 138, 100, 252, 202, 112, 68, 128, 0, 0, 0,
];

const CURRENT_INSTRUCTION: u16 = u16::MAX;

pub fn register_message(sender: &[u8; 32]) -> [u8; 84] {
    let mut message = [0u8; 84];
    message[..20].copy_from_slice(b"marks-gift-register:");
    message[20..52].copy_from_slice(&crate::ID);
    message[52..84].copy_from_slice(sender);
    message
}

pub fn claim_message(gift_id: u64, recipient: &[u8; 32]) -> [u8; 89] {
    let mut message = [0u8; 89];
    message[..17].copy_from_slice(b"marks-gift-claim:");
    message[17..49].copy_from_slice(&crate::ID);
    message[49..57].copy_from_slice(&gift_id.to_le_bytes());
    message[57..89].copy_from_slice(recipient);
    message
}

pub fn require_signed(sysvar: &AccountInfo, pubkey: &[u8; 32], message: &[u8]) -> ProgramResult {
    let instructions = Instructions::try_from(sysvar)?;
    let current = instructions.load_current_index();
    if current == 0 {
        return Err(fail("marks: missing claim-key signature"));
    }
    let proof = instructions
        .load_instruction_at(current as usize - 1)
        .map_err(|_| fail("marks: missing claim-key signature"))?;
    if proof.get_program_id() != &ED25519 {
        return Err(fail("marks: claim key was not verified"));
    }
    let data = proof.get_instruction_data();
    if data.len() < 2 || data[0] == 0 {
        return Err(fail("marks: claim key was not verified"));
    }
    let count = data[0] as usize;
    for index in 0..count {
        let start = 2 + index * 14;
        if start + 14 > data.len() {
            return Err(fail("marks: claim key was not verified"));
        }
        let public_offset = u16::from_le_bytes([data[start + 4], data[start + 5]]);
        let public_index = u16::from_le_bytes([data[start + 6], data[start + 7]]);
        let message_offset = u16::from_le_bytes([data[start + 8], data[start + 9]]);
        let message_len = u16::from_le_bytes([data[start + 10], data[start + 11]]) as usize;
        let message_index = u16::from_le_bytes([data[start + 12], data[start + 13]]);
        let mut found_key = [0u8; 32];
        if copy_bytes(
            &instructions,
            data,
            public_index,
            public_offset,
            &mut found_key,
        )
        .is_err()
        {
            continue;
        }
        if message_len != message.len() || message_len > 96 {
            continue;
        }
        let mut found_message = [0u8; 96];
        if copy_bytes(
            &instructions,
            data,
            message_index,
            message_offset,
            &mut found_message[..message_len],
        )
        .is_err()
        {
            continue;
        }
        if found_key == *pubkey && &found_message[..message_len] == message {
            return Ok(());
        }
    }
    Err(fail("marks: invalid claim signature"))
}

fn copy_bytes(
    instructions: &Instructions<pinocchio::account_info::Ref<'_, [u8]>>,
    current_data: &[u8],
    index: u16,
    offset: u16,
    out: &mut [u8],
) -> Result<(), ProgramError> {
    if index == CURRENT_INSTRUCTION {
        return copy_slice(current_data, offset, out);
    }
    let instruction = instructions
        .load_instruction_at(index as usize)
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    copy_slice(instruction.get_instruction_data(), offset, out)
}

fn copy_slice(source: &[u8], offset: u16, out: &mut [u8]) -> Result<(), ProgramError> {
    let start = offset as usize;
    let end = start
        .checked_add(out.len())
        .ok_or(ProgramError::InvalidInstructionData)?;
    if end > source.len() {
        return Err(ProgramError::InvalidInstructionData);
    }
    out.copy_from_slice(&source[start..end]);
    Ok(())
}
