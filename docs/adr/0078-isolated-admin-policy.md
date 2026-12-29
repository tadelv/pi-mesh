# ADR 0078 — Exercise stock policy compilation with a disposable admin folder

Add an opt-in variant of ADR 0067, using only the stock `testServer` admin
option and copies of the interrupted private store. Compile an explicit
requirement for the fence name, an operator folder of repositories,
`ownFolder: false` and `allowSources: []`. Supply the fence **only** via
the test admin folder. A missing required fence must fail selection even
when a same-name owner copy exists. Check the specific refusal before
trusting zero forks. A valid enforcing facet must see the actual pending
start, despite the owner's off preference. A valid inert same-name operator
facet is the matched counterexample; a successful boot alone is not proof.

Use a new private scratch directory on an ancestry the stock policy checker
trusts; never change the permissions of an existing parent to make it pass.
No system configuration, installed plugin, credential or service is touched.
The test harness trusts its user in place of the OS administrator. It tests
selection and runner behavior, not an OS boundary, tamper resistance,
production launch authority or the packaged supervisor.

Also pin the disposable federation store plugin via the operator source.
Check the stock switch projection for both requirements. Use valid local
and shared owner probes plus a separately staged and discarded local
repository as positive controls. No installed source or remote fetch.
