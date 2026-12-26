import { z } from 'zod';

/**
 * Order shapes. They mirror the `Order` union in `@nexum/sim`; `sim-compat.test.ts` checks both
 * directions at compile time. Range and ownership rules are the sim's job (`validateOrder`), so
 * that a rejected order carries a typed sim error code rather than a generic schema failure.
 */

export const GOODS = ['parts', 'power', 'data', 'supplies'] as const;
export const BUILDING_TYPES = [
  'workshop',
  'depot',
  'walls',
  'watchtower',
  'garage',
  'quarters',
] as const;
export const PURCHASABLE_CARRIER_KINDS = [
  'runner',
  'lockbox',
  'mule',
  'crewbus',
  'lookout',
] as const;
export const CARRIER_KINDS = ['foot', 'van', 'hauler', ...PURCHASABLE_CARRIER_KINDS] as const;
export const CREW_KIT_PATTERNS = ['breach', 'bulwark'] as const;
export const CREW_KIT_TIERS = [1, 2] as const;
export const STANCES = ['hold', 'pullback'] as const;

/** Maximum number of crews one order may name; a bound on payload size, not a game rule. */
export const MAX_CREWS_PER_ORDER = 64;

export const idSchema = z.string().min(1).max(64);
export const goodSchema = z.enum(GOODS);
/** Limit sale instruction; the sim applies the same price bounds as a manual market order. */
export const sellOnArrivalSchema = z.strictObject({ good: goodSchema, minPrice: z.number().int() });
export type SellOnArrival = z.infer<typeof sellOnArrivalSchema>;
export const hubCollectionSchema = z.strictObject({
  good: goodSchema,
  qty: z.number().int().positive(),
  makeRoom: goodSchema.optional(),
});
export const buildingTypeSchema = z.enum(BUILDING_TYPES);
export const carrierKindSchema = z.enum(CARRIER_KINDS);
export const purchasableCarrierKindSchema = z.enum(PURCHASABLE_CARRIER_KINDS);
export type PurchasableCarrierKind = z.infer<typeof purchasableCarrierKindSchema>;
export const crewKitPatternSchema = z.enum(CREW_KIT_PATTERNS);
export const crewKitTierSchema = z.literal(CREW_KIT_TIERS);
export const crewKitSchema = z.strictObject({
  pattern: crewKitPatternSchema,
  tier: crewKitTierSchema,
});
export type CrewKitPattern = z.infer<typeof crewKitPatternSchema>;
export type CrewKitTier = z.infer<typeof crewKitTierSchema>;
export type CrewKit = z.infer<typeof crewKitSchema>;
export const stanceSchema = z.enum(STANCES);
export const SIDES = ['buy', 'sell'] as const;
export const sideSchema = z.enum(SIDES);

const crewIds = z.array(idSchema).max(MAX_CREWS_PER_ORDER);

export const cargoRequestSchema = z.strictObject({
  parts: z.number().int().optional(),
  power: z.number().int().optional(),
  data: z.number().int().optional(),
  supplies: z.number().int().optional(),
});

export const orderSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('move'),
    carrierId: idSchema.nullable(),
    crewIds,
    to: idSchema,
  }),
  z.strictObject({
    type: z.literal('haul'),
    carrierId: idSchema.nullable(),
    crewIds,
    to: idSchema,
    cargo: cargoRequestSchema,
    /** Deliver this load to a contract you have taken; `to` must be the contract's hub. */
    contractId: idSchema.optional(),
    /** Take an open contract and depart together with its exact requested load. */
    acceptContract: z.literal(true).optional(),
    /** For an owned district to hub haul, prepay one empty return trip on arrival. */
    returnHome: z.boolean().optional(),
    sellOnArrival: sellOnArrivalSchema.optional(),
    /** Plan around currently visible enemy ambush streets at dispatch. */
    avoidAmbushes: z.boolean().optional(),
    /** For a delivery to your warehouse, clear only as much of this other good as needed. */
    makeRoom: goodSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('build'),
    districtId: idSchema,
    building: buildingTypeSchema,
  }),
  z.strictObject({
    type: z.literal('haul.fetch'),
    hub: idSchema,
    crewId: idSchema,
    carrierId: idSchema.nullable(),
    ...hubCollectionSchema.shape,
    avoidAmbushes: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('siege'),
    carrierId: idSchema.nullable(),
    crewIds,
    target: idSchema,
  }),
  z.strictObject({
    type: z.literal('settle'),
    carrierId: idSchema.nullable(),
    crewIds,
    target: idSchema,
    fallbackTarget: idSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('raid'),
    carrierId: idSchema.nullable(),
    crewIds,
    a: idSchema,
    b: idSchema,
    hours: z.number().int().min(1).max(8),
  }),
  z.strictObject({
    type: z.literal('reinforce'),
    carrierId: idSchema.nullable(),
    crewIds,
    to: idSchema,
  }),
  z.strictObject({
    type: z.literal('ambush.clear'),
    ambushId: idSchema,
    crewIds: crewIds.optional(),
    /** Omitted: an idle van at the crews' district if there is one; null: on foot. */
    carrierId: idSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('scout'),
    crewId: idSchema,
    carrierId: idSchema.nullable(),
    target: idSchema,
  }),
  z.strictObject({
    type: z.literal('stance'),
    districtId: idSchema,
    stance: stanceSchema,
  }),
  z.strictObject({ type: z.literal('recall'), movementId: idSchema }),
  z.strictObject({ type: z.literal('recruit'), districtId: idSchema }),
  z.strictObject({
    type: z.literal('crew.equip'),
    districtId: idSchema,
    crewId: idSchema,
    ...crewKitSchema.shape,
  }),
  z.strictObject({
    type: z.literal('carrier.buy'),
    districtId: idSchema,
    /** Runners and Garage specialists are for sale. Vans come with the plot. */
    kind: purchasableCarrierKindSchema,
  }),
  z.strictObject({ type: z.literal('carrier.recover'), carrierId: idSchema, crewId: idSchema }),
  z.strictObject({
    type: z.literal('reserve.plan'),
    target: idSchema,
    crewId: idSchema,
    carrierId: idSchema.nullable(),
  }),
  z.strictObject({ type: z.literal('reserve.cancel') }),
  z.strictObject({
    type: z.literal('market.place'),
    hub: idSchema,
    side: sideSchema,
    good: goodSchema,
    /** Centi-credits per unit (integer). */
    price: z.number().int(),
    /** Whole units. */
    qty: z.number().int(),
  }),
  z.strictObject({ type: z.literal('market.cancel'), orderId: idSchema }),
  z.strictObject({
    type: z.literal('contract.post'),
    hub: idSchema,
    good: goodSchema,
    /** Whole units wanted. */
    qty: z.number().int(),
    /** Whole credits, escrowed until the job ends. */
    reward: z.number().int(),
    /** Hours the taker gets to deliver. */
    hours: z.number().int(),
  }),
  z.strictObject({ type: z.literal('contract.take'), contractId: idSchema }),
  z.strictObject({ type: z.literal('contract.cancel'), contractId: idSchema }),
  z.strictObject({
    type: z.literal('job.take'),
    jobId: idSchema,
    crewId: idSchema,
    carrierId: idSchema.nullable().optional(),
  }),
]);

export type OrderBody = z.infer<typeof orderSchema>;

/** Typed rejection codes from `validateOrder`. Mirrors `ORDER_ERRORS` in `@nexum/sim`. */
export const ORDER_ERROR_CODES = [
  'unknown_actor',
  'unknown_crew',
  'unknown_carrier',
  'unknown_district',
  'unknown_movement',
  'not_owner',
  'crew_not_ready',
  'crew_busy',
  'carrier_busy',
  'carrier_locked',
  'not_colocated',
  'no_crew',
  'too_many_crews',
  'duplicate_unit',
  'invalid_target',
  'no_route',
  'empty_cargo',
  'bad_quantity',
  'over_capacity',
  'insufficient_goods',
  'insufficient_credits',
  'slot_unavailable',
  'max_level',
  'already_building',
  'already_recalled',
  'protected',
  'unknown_good',
  'bad_price',
  'unknown_order',
  'too_many_orders',
  'not_open_plot',
  'already_settling',
  'bad_edge',
  'bad_window',
  'too_many_raids',
  'protected_no_raid',
  'unknown_contract',
  'contract_taken',
  'contract_closed',
  'not_taker',
  'own_contract',
  'board_full',
  'too_many_contracts',
  'bad_reward',
  'wrong_cargo',
  'too_many_carriers',
  'garage_required',
  'crew_not_garrisoned',
  'district_besieged',
  'workshop_level_required',
  'kit_pattern_locked',
  'kit_tier_sequence',
  'unknown_job',
  'reserved_contract',
  'no_fuel',
  'return_home_unavailable',
  'delivery_space_unavailable',
  'hub_collection_unavailable',
  'auto_sale_unavailable',
  'invalid_fallback',
  'fallback_committed',
  'recovery_pending',
  'no_clear_route',
  'no_reserve',
  'contract_too_late',
] as const;
export const orderErrorCodeSchema = z.enum(ORDER_ERROR_CODES);
export type OrderErrorCode = z.infer<typeof orderErrorCodeSchema>;
