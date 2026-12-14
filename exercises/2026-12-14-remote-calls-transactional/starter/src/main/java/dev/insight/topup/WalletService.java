package dev.insight.topup;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/** Read side: the balance check every app screen calls. It needs a connection for a few milliseconds. */
@Service
public class WalletService {

    private final JdbcClient jdbc;

    public WalletService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public long balance(String walletId) {
        return jdbc.sql("SELECT balance FROM wallet WHERE id = ?")
                .param(walletId)
                .query(Long.class)
                .single();
    }
}
