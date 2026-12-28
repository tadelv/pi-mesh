# ADR 0058 — One preauthorized held confirmation on the isolated binding

Extend ADR 0057 for one injected `roam.confirm` callback only. The disposable
operator privately conveys the handle to the exact pinned origin after granting
one boolean for the live tool. This is not a request list, production approval
flow or a settled decision ID. Keep the four-second worker deadline. No default
activation, CLI, browser, standing policy or changes to paired RPC decisions.

Use ADR 0055 transport isolation plus the execution gate. Require the exact
acceptance, canonical handle and boolean. Recheck the answering transport
and execution permission at the original destination reservation, not the
placement caller's historical grant. Retain the local audit and deadline
checks. Return only the tuple and `state: confirmed` after verifying settlement.
Never return the handle, choice or marker. On uncertainty do not retry.
