package dev.insight.topup;

/** The partner bank that moves the money. In real life this is an HTTP call that can take seconds. */
public interface PartnerBankClient {

    /**
     * Charges the partner for a top-up.
     *
     * @return the partner's reference for the payment
     * @throws PartnerException when the partner declines or doesn't answer
     */
    String charge(String topUpId, String walletId, long amount);

    class PartnerException extends RuntimeException {
        public PartnerException(String message) {
            super(message);
        }
    }
}
