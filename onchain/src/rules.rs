//! Fees, gift limits, and the defined-risk payoff. A loan charges 1 percent, rounded up.

pub const UNIT: u64 = 1_000_000;
pub const MIN_GIFT_DAYS: u32 = 1;
pub const MAX_GIFT_DAYS: u32 = 90;
pub const DAY_SECONDS: i64 = 24 * 60 * 60;
pub const MAX_NOTE_BYTES: usize = 128;

pub fn platform_fee(amount: u64) -> Option<u64> {
    Some(amount.checked_mul(100)?.div_ceil(10_000))
}

/// Width of a capped call (`cap` above `strike`) or capped put (`cap` below `strike`).
pub fn option_width(call: bool, strike: u64, cap: u64) -> Option<u64> {
    let width = if call { cap.checked_sub(strike)? } else { strike.checked_sub(cap)? };
    if width == 0 { None } else { Some(width) }
}

/// `per_contract` USDC atoms times contracts, where one contract is `UNIT` micro.
pub fn option_notional(per_contract: u64, micro: u64) -> Option<u64> {
    if per_contract == 0 || micro == 0 {
        return None;
    }
    let total = (per_contract as u128).checked_mul(micro as u128)? / u128::from(UNIT);
    if total == 0 {
        return None;
    }
    u64::try_from(total).ok()
}

/// Shares bought when `payment` USDC atoms are spent at `price` atoms per share.
pub fn share_units(payment: u64, price: u64) -> Option<u64> {
    if payment == 0 || price == 0 {
        return None;
    }
    let units = (payment as u128).checked_mul(u128::from(UNIT))? / u128::from(price);
    if units == 0 {
        return None;
    }
    u64::try_from(units).ok()
}

/// Units whose value is at least twice `debt`, rounded up.
pub fn units_covering(debt: u64, price: u64) -> Option<u64> {
    if debt == 0 || price == 0 {
        return Some(0);
    }
    let need = (debt as u128).checked_mul(2)?.checked_mul(u128::from(UNIT))?;
    let units = (need + u128::from(price) - 1) / u128::from(price);
    u64::try_from(units).ok()
}

/// USDC atoms for `units` of a share at `price` atoms per share.
pub fn share_cost(units: u64, price: u64) -> Option<u64> {
    if units == 0 || price == 0 {
        return None;
    }
    let cost = (units as u128).checked_mul(u128::from(price))? / u128::from(UNIT);
    if cost == 0 {
        return None;
    }
    u64::try_from(cost).ok()
}

/// What the buyer is paid at settlement. Zero is a valid total loss of the premium.
pub fn option_payoff(call: bool, mark: u64, strike: u64, cap: u64, micro: u64) -> Option<u64> {
    let width = option_width(call, strike, cap)?;
    let intrinsic = if call {
        mark.saturating_sub(strike).min(width)
    } else {
        strike.saturating_sub(mark).min(width)
    };
    let total = (intrinsic as u128).saturating_mul(micro as u128) / u128::from(UNIT);
    u64::try_from(total).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fee_rounds_up() {
        assert_eq!(platform_fee(1), Some(1));
        assert_eq!(platform_fee(100), Some(1));
        assert_eq!(platform_fee(10_000), Some(100));
        assert_eq!(platform_fee(10_001), Some(101));
    }

    #[test]
    fn option_width_follows_the_side() {
        assert_eq!(option_width(true, 100, 130), Some(30));
        assert_eq!(option_width(false, 100, 70), Some(30));
        assert_eq!(option_width(true, 100, 100), None);
        assert_eq!(option_width(true, 100, 90), None);
        assert_eq!(option_width(false, 100, 110), None);
    }

    #[test]
    fn a_share_rounds_down_to_whole_atoms() {
        let price = 148_070_000;
        assert_eq!(share_units(price, price), Some(UNIT));
        assert_eq!(share_cost(UNIT, price), Some(price));
        assert_eq!(share_units(10_000_000, price), Some(67_535));
        assert_eq!(share_cost(67_535, price), Some(9_999_907));
        assert_eq!(share_units(1, price), None);
        assert_eq!(units_covering(1_010_000, 151_800_000), Some(13_307));
    }

    #[test]
    fn option_payoff_is_capped_at_the_width() {
        assert_eq!(option_notional(2_000_000, UNIT), Some(2_000_000));
        assert_eq!(option_notional(1, UNIT / 2), None);
        assert_eq!(option_payoff(true, 90, 100, 130, UNIT), Some(0));
        assert_eq!(option_payoff(true, 110, 100, 130, UNIT), Some(10));
        assert_eq!(option_payoff(true, 200, 100, 130, UNIT), Some(30));
        assert_eq!(option_payoff(false, 200, 100, 70, UNIT), Some(0));
        assert_eq!(option_payoff(false, 90, 100, 70, UNIT), Some(10));
        assert_eq!(option_payoff(false, 10, 100, 70, UNIT), Some(30));
    }
}
