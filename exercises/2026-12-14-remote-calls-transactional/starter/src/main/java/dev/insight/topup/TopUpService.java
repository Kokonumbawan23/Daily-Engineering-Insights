package dev.insight.topup;

import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Tops up a wallet: record the top-up, charge the partner bank, then credit the wallet.
 *
 * This works, and every test that only checks the end result passes. The problem is
 * what it holds while it waits. Your job: see the README.
 */
@Service
public class TopUpService {

    public enum Status { SUCCESS, FAILED }

    private final JdbcClient jdbc;
    private final PartnerBankClient partner;

    public TopUpService(JdbcClient jdbc, PartnerBankClient partner) {
        this.jdbc = jdbc;
        this.partner = partner;
    }

    @Transactional
    public Status topUp(String walletId, long amount) {
        String id = UUID.randomUUID().toString();
        jdbc.sql("INSERT INTO topup (id, wallet_id, amount, status) VALUES (?, ?, ?, 'PENDING')")
                .params(id, walletId, amount)
                .update();

        try {
            String partnerRef = partner.charge(id, walletId, amount);

            jdbc.sql("UPDATE topup SET status = 'SUCCESS', partner_ref = ? WHERE id = ?")
                    .params(partnerRef, id)
                    .update();
            jdbc.sql("UPDATE wallet SET balance = balance + ? WHERE id = ?")
                    .params(amount, walletId)
                    .update();
            return Status.SUCCESS;
        } catch (PartnerBankClient.PartnerException e) {
            jdbc.sql("UPDATE topup SET status = 'FAILED' WHERE id = ?")
                    .param(id)
                    .update();
            return Status.FAILED;
        }
    }
}
