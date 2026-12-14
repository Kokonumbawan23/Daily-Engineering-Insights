package dev.insight.topup;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;

@SpringBootTest
class TopUpServiceTest {

    @TestConfiguration
    static class Config {
        @Bean
        @Primary
        FakePartnerBank fakePartnerBank() {
            return new FakePartnerBank();
        }
    }

    @Autowired TopUpService topUps;
    @Autowired WalletService wallets;
    @Autowired FakePartnerBank partner;
    @Autowired JdbcClient jdbc;

    @BeforeEach
    void freshData() {
        partner.reset();
        jdbc.sql("DELETE FROM topup").update();
        jdbc.sql("DELETE FROM wallet").update();
        jdbc.sql("INSERT INTO wallet (id, balance) VALUES ('w-1', 0)").update();
    }

    @AfterEach
    void letEveryCallFinish() {
        partner.answerNow();
    }

    @Test
    @DisplayName("1. A balance check still works while two top-ups wait on a slow partner")
    void balanceCheckWorksWhilePartnerIsSlow() throws Exception {
        partner.holdNext(2);
        List<CompletableFuture<TopUpService.Status>> running = List.of(
                CompletableFuture.supplyAsync(() -> topUps.topUp("w-1", 50_000)),
                CompletableFuture.supplyAsync(() -> topUps.topUp("w-1", 25_000)));
        assertThat(partner.awaitCallsInside(5)).as("both top-ups reached the partner").isTrue();

        // The pool has 2 connections. If the top-ups are sitting on them while they wait,
        // this read can't get one and fails after the 500 ms connection timeout.
        try {
            wallets.balance("w-1");
        } catch (DataAccessException e) {
            fail("The balance check got no database connection: both are held by top-ups that are "
                    + "waiting on the partner. (" + e.getMostSpecificCause().getMessage() + ")");
        }

        partner.answerNow();
        for (var r : running) {
            assertThat(r.get(5, TimeUnit.SECONDS)).isEqualTo(TopUpService.Status.SUCCESS);
        }
        assertThat(wallets.balance("w-1")).isEqualTo(75_000);
    }

    @Test
    @DisplayName("2. No database transaction is open while the partner is called")
    void partnerIsCalledOutsideATransaction() {
        assertThat(topUps.topUp("w-1", 10_000)).isEqualTo(TopUpService.Status.SUCCESS);
        assertThat(partner.transactionOpenDuringCall)
                .as("transaction open during the partner call")
                .isFalse();
    }

    @Test
    @DisplayName("3. The PENDING row is saved before the partner is called")
    void pendingRowIsCommittedBeforeTheCall() throws Exception {
        partner.holdNext(1);
        var running = CompletableFuture.supplyAsync(() -> topUps.topUp("w-1", 10_000));
        assertThat(partner.awaitCallsInside(5)).isTrue();

        // Read from a different connection, the way a recovery job or support screen would.
        List<String> seen = jdbc.sql("SELECT status FROM topup WHERE wallet_id = 'w-1'").query(String.class).list();
        assertThat(seen).as("top-ups other connections can see during the call").containsExactly("PENDING");

        partner.answerNow();
        assertThat(running.get(5, TimeUnit.SECONDS)).isEqualTo(TopUpService.Status.SUCCESS);
    }

    @Test
    @DisplayName("4. A declined top-up is kept as FAILED and the balance doesn't change")
    void declinedTopUpIsRecorded() {
        partner.declineNext();
        assertThat(topUps.topUp("w-1", 10_000)).isEqualTo(TopUpService.Status.FAILED);
        assertThat(jdbc.sql("SELECT status FROM topup").query(String.class).list()).containsExactly("FAILED");
        assertThat(wallets.balance("w-1")).isZero();
    }

    @Test
    @DisplayName("5. A successful top-up is SUCCESS with the partner's reference, and the wallet is credited")
    void successfulTopUpCreditsTheWallet() {
        assertThat(topUps.topUp("w-1", 10_000)).isEqualTo(TopUpService.Status.SUCCESS);
        assertThat(jdbc.sql("SELECT status FROM topup").query(String.class).single()).isEqualTo("SUCCESS");
        assertThat(jdbc.sql("SELECT partner_ref FROM topup").query(String.class).single()).startsWith("PB-");
        assertThat(wallets.balance("w-1")).isEqualTo(10_000);
    }

    @Test
    @DisplayName("6. A top-up that can't be credited is never left as SUCCESS")
    void statusAndBalanceChangeTogether() {
        // The wallet limit is IDR 20 million, so crediting 25 million fails after the partner said yes.
        assertThatThrownBy(() -> topUps.topUp("w-1", 25_000_000)).isInstanceOf(DataAccessException.class);
        assertThat(jdbc.sql("SELECT status FROM topup").query(String.class).list())
                .as("status of a top-up whose credit failed")
                .doesNotContain("SUCCESS");
        assertThat(wallets.balance("w-1")).isZero();
    }
}
