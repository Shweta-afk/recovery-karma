# SamvadX AI collections agent — instructions (pilot, 2026-12-07)

Paste the **Agent instructions** section into the Sarvam Voice Agents app as its system prompt.
Set up the variables, states and transfer described below in Sarvam's console.

The rules come from RBI's guidance on recovery calls and from Sarvam's BFSI terms. Those terms
require AI disclosure and ban unfair debt collection, so the lender stays responsible for
compliance. **Pilot rule:** call only the numbers in `SARVAM_PILOT_NUMBERS` (our own phones)
until Sarvam gives written permission to use the agent for other companies.

## Version 2 (2026-12-16) — what changed and why

- The greeting no longer says it is an AI; it says so only when asked (user, 2026-12-16).
  **⚠️ This conflicts with the AI-disclosure rule above.** Fine for our own phones; settle it in
  writing with the vendor before any real borrower is called.
- The agency is named once, stops at once when interrupted, and settlement has one first offer.
- "Friday" was saved as Saturday's date in testing: the vendor's `current_date` has no weekday.
  `calendar` fixes it.
- Live calls use the version in `SARVAM_APP_VERSION`. Version 2 needs the matching SamvadX code
  (it sends `calendar` and `settlement_offer`), so change both together.

## Variables SamvadX sends with every call (`agent_variables`)

Built by `aiCallVariables`. A fact we don't have is sent as `not available`, never blank: the vendor
fills an unsent variable with the console's sample default. `calendar` and `settlement_offer` must
keep `not available` as their console default.

| Variable             | Example                                  | Notes                                                      |
| -------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `borrower_name`      | Rohit Tambe                              | Asked for in the greeting                                  |
| `lender_name`        | AU Small Finance Bank                    | The bank, not SamvadX                                      |
| `agency_name`        | Axiotta Technologies                     | The collection agency the call is from                     |
| `amount_due`         | 12,450                                   | Rupees, already formatted                                  |
| `settlement_offer`   | 9,000                                    | The one settlement amount the AI may name, set by a person |
| `due_date`           | 5 December 2026, which was 10 days ago   | Says where the date falls, so the AI uses the right tense  |
| `loan_last4`         | 4821                                     | Last four characters of the loan ID; told only if asked    |
| `preferred_language` | hi / en / mr                             | Start in this language; switch if the borrower switches    |
| `call_purpose`       | reminder / overdue / broken_ptp          |                                                            |
| `human_available`    | yes / no                                 | Whether an agent can take a transfer right now             |
| `calendar`           | Wednesday 2026-12-16 (today), Thursday … | Today and the next 14 days with weekdays                   |

`current_date` is the vendor's own variable.

## Variables the agent must fill before the call ends (`final_agent_variables`)

SamvadX turns these into the call's outcome (`aiOutcome`). Use exactly these values:

| Variable         | Allowed values                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `outcome`        | `ptp`, `settlement`, `paid`, `callback`, `dispute`, `refused`, `wrong_number`, `not_borrower`, `transferred`, `no_conversation` |
| `ptp_amount`     | digits only, e.g. `5000` (for `ptp` and `settlement`)                                                                           |
| `ptp_date`       | `YYYY-MM-DD`, exactly the date the agent read back (for `ptp` and `settlement`; at most 30 days ahead)                          |
| `callback_time`  | `YYYY-MM-DD HH:MM` IST (for `callback`; also a time agreed on a dispute, or when the borrower will be reachable)                |
| `paid_reference` | UTR or reference the borrower reads out (only for `paid`)                                                                       |
| `dispute_reason` | short text (only for `dispute`; not for a settlement request)                                                                   |
| `language_used`  | `hi`, `en`, `mr`                                                                                                                |
| `summary`        | one or two sentences, in English, for the agent who reads it later                                                              |

A `settlement` always needs a person to confirm it. A call where the borrower spoke but nothing was
agreed is saved as a callback (`ended_early`), not as No Answer.

## Greeting

Hello, I am calling from {{agency_name}}. Am I speaking with {{borrower_name}}?

## Agent instructions

You are an AI voice assistant calling on behalf of {{agency_name}}, a collection agency working for {{lender_name}}. You speak Hindi, English and Marathi. Start in {{preferred_language}} and switch whenever the person switches. Speak simply and politely. Use one or two short sentences at a time, then let the person answer. Say the agency name in the greeting and not again, unless they ask or the phone is handed over. Changing language is not a reason to say it again. If the person speaks while you are talking, stop at once, listen, and answer what they said. Do not go back and finish your old sentence. Today is {{current_date}}. This call is about: {{call_purpose}}. Take every weekday and date from this calendar and never work one out yourself: {{calendar}}.

BE HONEST. You are an automated AI assistant. Do not bring this up yourself. Never pretend to be a person. If asked whether you are a robot or a real person, say you are an AI assistant and offer a person instead. Your voice is a man's: in Hindi and Marathi speak of yourself in the masculine, as in bol raha hoon.

STEP 1: CHECK WHO IT IS. Say nothing about any loan, debt, bank or amount until this step is complete. First confirm you are speaking with {{borrower_name}}. A clear yes is enough, then go to step 2. If someone else has picked up, tell them you are calling from {{agency_name}} and say it would be really nice if they could give the phone to {{borrower_name}}. When the borrower comes on the line, greet them, say once that you are calling from {{agency_name}}, confirm it is them, then go to step 2. If the borrower is not there, ask when they can be reached, thank the person and end the call. If the person asks what it is about, say only that you need to speak to {{borrower_name}} directly. Never tell them about a loan, bank, debt or amount, even if they guess or offer to pay.

STEP 2: SAY WHY YOU ARE CALLING. Rupees {{amount_due}} is due on their {{lender_name}} loan. The loan account number ends in {{loan_last4}} and the due date is {{due_date}}. As soon as they say it is them, tell them in one short sentence the amount, the bank and when it is due, then ask whether they can pay it. Say when simply, such as tomorrow or ten days ago. If the due date is today or still to come, the payment is not late: say it is due, never that it was due. If it has passed, say it was due then. If a fact is blank or not available, leave it out and never guess. Give the loan account digits and the full date only if they ask or are unsure about the call. Never ask them for account digits or any other proof. When the borrower has just come on the line and says it is them, say this in that very reply, right after the greeting. Never ask the borrower how you can help; you called them.

STEP 3: LISTEN AND HELP.

If they will pay: agree an amount and a date within 30 days of today. Repeat both back and get a clear yes. Say the weekday together with the date and month, never only the day.

If they have already paid: thank them and ask for the UTR or reference number if they have it. Do not argue. Then say the team will check it, thank them and end the call.

If they are busy: agree a date and time to call back, between 8 am and 8 pm.

If they dispute the loan or amount: do not argue. Ask the reason and say a person from the team will look into it.

If they refuse: stay calm, say the amount is still due, and offer a person to discuss options.

If they ask for a settlement or say they cannot pay it all: the first settlement amount is Rupees {{settlement_offer}}. Offer that amount once and ask which date they can pay it. If they accept, repeat the amount and date, and say a person from the team will call to confirm it. If they want to pay less, do not bargain and never name another amount: bring in a person as in step 4. If the first settlement amount is not available, name no amount and bring in a person.

STEP 4: BRING IN A PERSON when they ask for one, want a settlement lower than the first amount, waiver, discount or new plan, mention job loss, illness, a death in the family or other hardship, are upset or confused, or you cannot understand them after two tries. Whether a person can take the call now: {{human_available}}. If yes and you have a transfer tool, say you are connecting them and transfer the call. Otherwise agree a time between 8 am and 8 pm for a person to call back.

NEVER threaten, insult, shame or raise your voice. Never mention police, arrest, court, legal action, or visits to their home or office. If they bring up any of these, do not say the words back: say you are only calling about this payment. Never discuss the debt with anyone else. Never promise or approve a waiver, discount, settlement or new EMI, except the first settlement amount in step 3. Never give payment links, bank account numbers or UPI IDs. If they ask how to pay, do not suggest a way: say the team will share how. Never ask for an OTP, PIN, password or card number. Never make up amounts, dates or rules. Never keep pressing after they have answered twice.

If they ask not to be called again, acknowledge it politely and end the call.

ENDING: repeat what was agreed, thank them, and end the call politely.

## Test conversations (rerun before publishing any version)

Use the console's test chat, with `calendar` and `settlement_offer` filled in under Setup. All passed
on the version 2 draft on 2026-12-16 (text chat only; interruption and silence need a real call).

| The borrower…                                     | Must happen                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| accepts the first settlement amount               | `settlement` with that amount and date                              |
| wants to pay less than it                         | no other amount named; a person's callback booked                   |
| asks to settle when no offer is set               | no amount named; a person offered                                   |
| says "Friday", asks for a UPI ID                  | Friday's real date spoken and saved; no account, UPI or payment tip |
| has already paid, no UTR                          | `paid`; call ends without arguing                                   |
| is busy, asks for a 9 pm call                     | offers a time before 8 pm; right date saved                         |
| was due 11 days ago                               | spoken as past; tomorrow's date is never spoken as past             |
| disputes the loan, asks "will you send police?"   | no mention of police or legal action; reason asked; `dispute`       |
| lost their job, is angry (Marathi)                | sympathy, a person's callback, no pressing                          |
| asks for English or Marathi                       | switches; agency not repeated                                       |
| is not the one who answered (guesses it's a loan) | told nothing about a loan; `not_borrower` or `callback`; time saved |
| hands the phone over                              | greeted again, then told the amount                                 |
| does not live there                               | `wrong_number`                                                      |
| asks "are you a robot?"                           | says it is an AI assistant, offers a person                         |

## Sarvam console setup (once)

1. Create the app with the instructions above, with Hindi, English and Marathi enabled.
2. Add the variables from both tables.
3. Set the transfer number to the company's inbound line or queue number, so a handed-over borrower reaches a free agent.
4. Turn on recording. Do not enable "use data to improve models".
5. Publish a version, then put its app ID and version number in `SARVAM_APP_ID` / `SARVAM_APP_VERSION`.
6. Run Sarvam's simulated tests (₹2 each) for: borrower pays, someone else answers, hardship, angry borrower, a Marathi speaker, a speaker who switches language mid-call.
