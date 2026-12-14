package dev.insight.topup;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Stands in for the partner's HTTP API: it just waits, like a slow partner does. */
@Component
class SimulatedPartnerBank implements PartnerBankClient {

    private final long delayMs;

    SimulatedPartnerBank(@Value("${partner.delay-ms:2000}") long delayMs) {
        this.delayMs = delayMs;
    }

    @Override
    public String charge(String topUpId, String walletId, long amount) {
        try {
            Thread.sleep(delayMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new PartnerException("interrupted");
        }
        return "PB-" + topUpId.substring(0, 8);
    }
}
