# 15-minute demo call

Purpose: 15-minute demo call script. Last reviewed: 2026-12-16.

This extends `docs/GO_TO_MARKET.md` §1 and §3. Before the call, open the
store's demo agent and three of its real questions (shipping, returns, an
order question).

## Script

| Min   | Step             | What to say or do                                                                                                                                                               |
| ----- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–2   | Open             | Thank them. "In 15 minutes I'll show you the agent we built from your store's pages, then you decide if it's worth trying."                                                     |
| 2–4   | Their pain       | Ask: "Which questions do you answer most? When do they come in? What happens to messages at night?" Write down 3 questions.                                                     |
| 4–9   | Live demo        | Ask the demo agent their 3 questions, in their customers' words. Open the source it shows. Ask one question their pages don't cover, and show it saying so instead of guessing. |
| 9–11  | How it goes live | Sign up (free plan, no card), add the store's website as a source, test in preview, then add the chat widget to the site.                                                       |
| 11–13 | Price            | Free to start, no card; 14-day Growth trial. Starter SAR 149, Growth SAR 449 a month, plus 15% VAT at checkout. Founding 50 terms from the one-pager.                           |
| 13–15 | Next step        | Agree one action and a date: "Sign up today and I'll check your first answers with you on <day>." Log the outcome in the tracker.                                               |

## Objection answers

| Objection                        | Answer                                                                                                                                                                                                                                                                            | Source (#121 row)             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| "AI makes things up."            | It answers from your content and shows its sources. When it finds nothing in your sources to back an answer, it's set up to say so instead of guessing. No AI model can guarantee every answer is right, so your team can take over any conversation.                             | Rows 3, 4                     |
| "My customers write in dialect." | It replies in Arabic and English. We haven't published a dialect-by-dialect quality measure yet, so ask the demo yourself, in your customers' words.                                                                                                                              | Rows 5, 8                     |
| "Setup is hard."                 | Your demo agent is already built from your public pages. I'll show you the steps to go live now.                                                                                                                                                                                  | Row 8                         |
| "It's expensive."                | Free to start, no card. Your first workspace gets Growth free for 14 days. Then Starter is SAR 149 a month; prices exclude 15% VAT, added at checkout. The first 50 stores that subscribe before 1 February 2027 get 50% off, price locked for 24 months. Plan limits can change. | Rows 1, 2, 6; owner decisions |
| "I need WhatsApp."               | Not yet. WhatsApp hasn't launched; today the agent runs on your website. I won't promise a date.                                                                                                                                                                                  | Row 10                        |
| "Where is my data hosted?"       | I'll check and come back to you. (No hosting claim is approved; ask the owner.)                                                                                                                                                                                                   | Rule 1                        |
| "Is it PDPL compliant?"          | Our review against the PDPL isn't finished, so we don't make any PDPL claim yet. Our security controls are on `/security`.                                                                                                                                                        | Rows 9, 7                     |
| "How are you different from X?"  | Don't name or compare competitors. Show what Baynun does: answers from their content, shows sources, says so instead of guessing, team takes over.                                                                                                                                | Rows 3, 4; #124 parked        |
| "Who else uses it?"              | We have no customer names to share yet.                                                                                                                                                                                                                                           | `hasCustomerProof` off        |

## Don't say

- Any price, discount or Founding-50 term other than the one-pager's.
- That online payment is open, or that every answer is right.
- Any competitor's name or a comparison (#124 is parked).
- "About a minute" for the demo, "understands your dialect", "reply within 4 hours".
- "Hosted in Saudi Arabia", "PDPL compliant", "ZATCA compliant", "certified".
- "Answers only from your sources" (web search and tools can be switched on).
- "Most popular", customer counts, ratings or logos.
- Any WhatsApp date.
