CREATE TABLE wallet (
    id      VARCHAR(40) PRIMARY KEY,
    balance BIGINT NOT NULL CHECK (balance <= 20000000)  -- a wallet holds at most IDR 20 million
);

CREATE TABLE topup (
    id          VARCHAR(40) PRIMARY KEY,
    wallet_id   VARCHAR(40) NOT NULL REFERENCES wallet (id),
    amount      BIGINT      NOT NULL,
    status      VARCHAR(10) NOT NULL,  -- PENDING, SUCCESS or FAILED
    partner_ref VARCHAR(60)
);
