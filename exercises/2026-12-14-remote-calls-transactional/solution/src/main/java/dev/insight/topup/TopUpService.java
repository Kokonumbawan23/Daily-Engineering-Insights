package dev.insight.topup;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Reference solution: save, call, finish.
 *
 * 1. A short transaction commits the PENDING row, so it survives a crash and other connections see it.
 * 2. The partner is called with no transaction open, so no connection is held while it is slow.
 * 3. A second short transaction records the result and credits the wallet together.
 *
 * TransactionTemplate is used instead of @Transactional on private methods, because a call from
 * one method to another in the same class skips Spring's proxy, so the annotation would do nothing.
 * A real system also needs a job that finishes top-ups stuck in PENDING (ask the partner by id).
 */
@Service
public class TopUpService {

    public enum Status { SUCCESS, FAILED }

    private final JdbcClient jdbc;
    private final PartnerBankClient partner;
    private final TransactionTemplate tx;

    public TopUpService(JdbcClient jdbc, PartnerBankClient partner, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.partner = partner;
        this.tx = tx;
    }

    public Status topUp(String walletId, long amount) {
        String id = UUID.randomUUID().toString();

        // 1. Save: one insert, committed straight away.
        tx.executeWithoutResult(s -> jdbc
                .sql("INSERT INTO topup (id, wallet_id, amount, status) VALUES (?, ?, ?, 'PENDING')")
                .params(id, walletId, amount)
                .update());

        // 2. Call: no transaction, no connection held, however slow the partner is.
        String partnerRef;
        try {
            partnerRef = partner.charge(id, walletId, amount);
        } catch (PartnerBankClient.PartnerException e) {
            tx.executeWithoutResult(s -> jdbc.sql("UPDATE topup SET status = 'FAILED' WHERE id = ?")
                    .param(id)
                    .update());
            return Status.FAILED;
        }

        // 3. Finish: status and balance change together, or not at all.
        tx.executeWithoutResult(s -> {
            jdbc.sql("UPDATE topup SET status = 'SUCCESS', partner_ref = ? WHERE id = ? AND status = 'PENDING'")
                    .params(partnerRef, id)
                    .update();
            jdbc.sql("UPDATE wallet SET balance = balance + ? WHERE id = ?")
                    .params(amount, walletId)
                    .update();
        });
        return Status.SUCCESS;
    }
}
