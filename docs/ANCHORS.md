# SEP-24 Anchor Integration (Fiat On/Off-Ramp)

**Status: not shipped.**

OphirPay does not currently offer a fiat on/off-ramp. An earlier SEP-24
interactive deposit/withdraw client (`src/lib/sep24.ts`, issue #821) was never
wired into any page, component or route, so it was removed in #2248 rather than
kept as unmaintained code. It remains in the git history.

## If this is rebuilt

- Use [SEP-1][sep1] discovery of the anchor's `stellar.toml`; never hardcode
  anchor endpoints.
- Use the [SEP-24][sep24] interactive flow, so KYC/AML and the fiat leg stay
  with the anchor. OphirPay never holds fiat and never performs KYC.
- Ship it together with the Receive and Send page entry points and a test, and
  start with testnet anchors.

[sep24]: https://stellar.org/protocol/sep-24
[sep1]: https://stellar.org/protocol/sep-1
