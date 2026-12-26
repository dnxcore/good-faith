// Our own x402 facilitator, in this process: no hosted service and no API key. It checks the signed
// transfer, pays the network fee and submits it.
import { x402Facilitator } from '@x402/core/facilitator';
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { NETWORK } from '../shared/network.ts';

/** A transfer to a new deposit address pays rent, which costs more than the library's default cap. */
const MAX_FEE_STROOPS = 2_000_000;

export interface Facilitator {
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
}

export function createFacilitator(sponsorSecret: string): Facilitator {
  const signer = createEd25519Signer(sponsorSecret, NETWORK);
  return new x402Facilitator().register(
    NETWORK,
    new ExactStellarScheme([signer], { maxTransactionFeeStroops: MAX_FEE_STROOPS }),
  );
}
