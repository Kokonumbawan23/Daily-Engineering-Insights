# Exercise: free the connection while the partner is slow

From the insight *Keep remote calls out of `@Transactional`* (Monday, 14 Dec 2026).

`TopUpService.topUp` saves a PENDING top-up, charges the partner bank, then marks it SUCCESS and
credits the wallet, all inside one `@Transactional` method. It gives the right result, but it keeps
a database connection for the whole partner call. The pool here has only 2 connections, so two
slow top-ups are enough to block every other request.

## Run it

Needs Java 21+ and Maven 3.9+.

```bash
mvn test
```

Three of the six tests fail. That's expected:

1. A balance check still works while two top-ups wait on a slow partner
2. No database transaction is open while the partner is called
3. The PENDING row is saved before the partner is called

## Your task (about 25 minutes)

Change only `src/main/java/dev/insight/topup/TopUpService.java` until all six tests pass.
Don't change the tests, `application.properties` or the pool size.

Keep in mind:

- Marking SUCCESS and crediting the wallet must still happen together (test 6 checks this).
- A declined top-up must still end up as FAILED (test 4).

<details>
<summary>Hint</summary>

Split the work into *save, call, finish*: a short transaction that commits the PENDING row, the
partner call with no transaction open, then a second short transaction for the result. Try
`TransactionTemplate`. Why not `@Transactional` on two private methods in the same class?
</details>

## Stretch

- Add a scheduled job that finds top-ups stuck in PENDING for more than a minute and asks the
  partner what happened (by top-up id), so a crash between "call" and "finish" never loses money.
- Set `partner.delay-ms=2000` and run the app with a load tool against a balance endpoint to see
  the same effect outside the tests.

The reference solution is on the post's page, under "Show the solution".
