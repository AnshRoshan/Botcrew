# Direct text reply context

For an ordinary seat chat reply with tool loops off, Botcrew plans the final text completion before sending it. Both the JSON and streaming reply use the same selection rule. The seat's instructions (including saved skills), recalled memory block, and current message including the text already admitted by attachment handling are required. The seat's effective maximum output is reserved. If those do not fit, no direct completion is sent. Routing or other separately authorized requests are not covered by this claim.

The planner works from the 64 newest rows for the selected workspace and seat. One lookahead row distinguishes “earlier rows not loaded” from “no earlier rows.” It includes the newest contiguous group of earlier exchanges that fit, keeping a question and its loaded answers together. A leading answer without a loaded question and previous provider errors do not become standalone context. This does not change stored messages or load previous attachment bytes.

Open **Context budget** beneath a supported reply. Input is estimated as UTF-8 text bytes divided by four, rounded up per message, plus four framing tokens per message and three per request. This is a heuristic, not a tokenizer, capacity probe, billed usage or spending limit. The window is the profile's local estimate (including existing defaults when unset), not proof of what the provider supports. The byte count measures the serialized JSON body of the last attempted direct completion, not headers, accumulated retries, or input tokens.

No receipt is inferred for old replies, image requests, consultations, handoffs, tool loops, or routines. The current attachment reader's text limits still apply.
