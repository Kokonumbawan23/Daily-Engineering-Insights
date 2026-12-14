package dev.insight.topup;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * A partner bank the tests control. It holds each call open until the test says "answer now",
 * and remembers whether a database transaction was open on the calling thread.
 */
class FakePartnerBank implements PartnerBankClient {

    private volatile CountDownLatch entered = new CountDownLatch(0);
    private volatile CountDownLatch answer = new CountDownLatch(0);
    private volatile boolean decline;
    volatile Boolean transactionOpenDuringCall;

    /** The next {@code calls} calls wait inside the partner until {@link #answerNow()}. */
    void holdNext(int calls) {
        entered = new CountDownLatch(calls);
        answer = new CountDownLatch(1);
    }

    boolean awaitCallsInside(long seconds) throws InterruptedException {
        return entered.await(seconds, TimeUnit.SECONDS);
    }

    void answerNow() {
        answer.countDown();
    }

    void declineNext() {
        decline = true;
    }

    void reset() {
        entered = new CountDownLatch(0);
        answer = new CountDownLatch(0);
        decline = false;
        transactionOpenDuringCall = null;
    }

    @Override
    public String charge(String topUpId, String walletId, long amount) {
        transactionOpenDuringCall = TransactionSynchronizationManager.isActualTransactionActive();
        entered.countDown();
        try {
            if (!answer.await(10, TimeUnit.SECONDS)) {
                throw new PartnerException("test never answered");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new PartnerException("interrupted");
        }
        if (decline) {
            throw new PartnerException("declined by partner");
        }
        return "PB-" + topUpId.substring(0, 8);
    }
}
