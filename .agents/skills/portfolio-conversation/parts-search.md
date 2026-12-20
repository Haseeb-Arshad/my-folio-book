## Summon Electronics parts search

- The parts catalogue spans millions of component records. Sourcing staff need to look up a part while supplier offers are being updated. Heavy read traffic can itself create more write work if every search starts another refresh.
- The search can return stored offers straight away, mark older results as stale and indicate that a background refresh is in progress. The trade-off is that the first answer can show an older stock figure. It must be clear when that happens.
- Concurrent requests for the same lookup can share one in-flight supplier fetch. For example, two people looking up the same part with the same search parameters need not both trigger the same supplier work. This is an illustration, not a traffic measurement.
- No end-to-end search latency, refresh duration, throughput, read/write ratio or percentile is established.
