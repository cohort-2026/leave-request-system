/**
 * Locked ZAR catalog for the public pricing page (#106 / S18 #338).
 * Matches GET /api/billing/plans: Starter is selectable; other tiers are coming soon.
 */
export type Plan = {
  id: 'starter' | 'growth' | 'business'
  name: string
  priceZar: number
  priceLabel: string
  seatLimit: number
  comingSoon: boolean
}

export const SELECTABLE_PLAN_ID = 'starter' as const

export const PLANS: Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    priceZar: 199,
    priceLabel: 'R199',
    seatLimit: 15,
    comingSoon: false,
  },
  {
    id: 'growth',
    name: 'Growth',
    priceZar: 499,
    priceLabel: 'R499',
    seatLimit: 50,
    comingSoon: true,
  },
  {
    id: 'business',
    name: 'Business',
    priceZar: 1199,
    priceLabel: 'R1 199',
    seatLimit: 200,
    comingSoon: true,
  },
]

export const VAT_NOTE =
  'Prices in South African Rand (ZAR), exclusive of 15% VAT.'
