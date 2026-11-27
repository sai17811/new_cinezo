# Theatre pilot operations

## Payments and fulfilment

Start from the order code and store. Record the internal order ID, captured payment reference and amount in paise. For an unknown collection, check the provider order receipt, all attempts, currency and captured status. Use the original order. A new checkout is an independent charge. For an unanswered kitchen order check its acceptance deadline and refund obligation. A late capture after expiration enters the refund path.

An uncertain transfer is held. Finance checks provider payment transfers and the movement ID in notes, then matches linked account, currency and amount. Do not manually repeat the transfer. Match the processed transfer to the provider settlement and the bank evidence. Recovery and customer refund remain separately traceable. Keep a record of unresolved and reversed amounts before reopening releases.

Use the store switch to close new ordering during a show or at capacity. Global checkout and transfer flags are separate. Keep the worker running to reconcile existing orders. A runner who loses connectivity should refresh the board. After a failed handoff, check physical custody before reassigning.

## Staging and recovery

Use isolated staging PostgreSQL and Razorpay test credentials. Restrict staging access at the ingress. Serve web and API on the same HTTPS origin. Preserve the webhook raw body. Set ACCESS_LOG=1 for request correlation. Keep the previous deploy available until migration counts, payment references and active orders reconcile. Roll back application code before considering schema changes. Record a named operator for each provider, database and alert channel.

The encrypted logical backup scripts require matching PostgreSQL command-line tools, age, an offline recovery identity and a separately managed backup location. Run backup.sh with a new target filename, transfer it to the approved offsite location, and restore into a fresh database using restore.sh. Verify counts, sample tracking rights, captured totals and payable balances for each store before treating the backup as recoverable. Never restore a production copy into a network with live provider credentials.

## Credentials and release

Rotate the previously embedded Razorpay test credential in the provider dashboard. Configure chosen merchant terms, seller information, fee model, tax settings and verification evidence. Record the authorized operator and time. Keep test receipts and simulated bank references separate from live evidence.
