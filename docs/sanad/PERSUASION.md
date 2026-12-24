# Sanad: how the offer and the model answers convince

Owner, Dec 22: «اقرأ عن مصادر إزاي نقنع العميل علشان الذكاء الاصطناعي يعرف يقنع العميل مش يقوله كلام وخلاص». This note keeps the
evidence behind `funnel/sales-answer.ts` (the prompt and its guard) and behind the offer texts in `funnel/copy.ts`, so a later edit knows what each rule is for.
No customer data here: the wordings are paraphrased.

## What the campaign showed (Dec 21 to 23)

| Seen in the chats | What it means | What the product does now |
|---|---|---|
| 91 people saw the 250 EGP offer, 39 of the first 81 never wrote again, nobody paid | The offer was one line with a price and no reason | The offer lists what they get, two numbered choices, and what the money does **not** buy |
| «أنا اللي هدفع؟», «هدفع 250 ولا هاخد 250؟» | A job seeker expects to receive money, not to pay it | The first answer says plainly who pays and for what; «الفلوس مقابل البحث وتجهيز الـCV، مش مقابل الوظيفة نفسها» is in the offer |
| «لما أشتغل أدفع» | They see the fee as a placement fee | The answer explains that hiring is the company's decision and the work starts on day one |
| «نصب؟» | In Egypt people are told, rightly, that paying for a job is a scam | Agree first, then checkable facts: no job is sold, no guarantee, cveeez.net, the smallest price |
| «شكرا» and «هفكر» ended the chat | Nobody learned the reason | One question about the reason, once, then a goodbye |
| «اشترك» brought a price list and about 25 lines of payment methods | The moment of yes became reading work | The chosen plan and its price come first |
| 12 of 57 lists shown to people with 5 to 38 years opened with a «Junior» post, right before the price | The sample of the service argued against it | Junior posts go last from 5 years and are dropped from 8 (#129) |
| «1» then «صح» to the profile card bought the subscription | An old answer was read as a new one | A bare answer counts only after the offer was delivered (`state.offerQuestion`) |
| Right after choosing the week, «مصانع» was answered with «مجالك لسه مش متاح» (Dec 24) | The model was asked, and guessed which fields are open | The field is searched, or the city is asked first; the guard drops an answer that calls an open field closed |
| «المرتب كام؟», «كام ساعة؟» got «مش عندي» while the post said it | The model saw the title, the company and the city only | It gets 500 characters of the post itself, with every contact removed |
| The price came about 18 minutes and nine messages in, and 113 of 225 went silent at it (Dec 24) | «مجانًا» was all they had read until then | What Sanad is, what is free and the lowest price are said with the consent question, once |
| 61 of 225 were shown no job in their field and place, and got the offer anyway | We asked for money for a search that had just found nothing | They get the CVeeez Talent link instead; the offer comes when a search finds something near them |

## Evidence used

| Rule in the prompt or the copy | Source |
|---|---|
| Fill the answer with concrete, checkable facts. Personal flattery adds little. | Hackenburg et al., conversational AI persuasion: [Science](https://www.science.org/doi/10.1126/science.aea3884), [preprint](https://arxiv.org/html/2507.13919v1). The same work found that the more persuasive settings were also less accurate, which is why `safeAnswer` checks every sentence. |
| Concrete words («CV لكل وظيفة», «كل يوم عمل») instead of adjectives | [Packard & Berger 2021](https://pdfs.semanticscholar.org/0f5c/854d0968a367ca81bc667b256304af01533f.pdf) |
| Say the downside (no guarantee, few jobs outside Cairo and Giza) next to its answer | [Eisend 2006, two-sided advertising](https://www.researchgate.net/publication/240488833_Two-sided_advertising_A_meta-analysis) |
| A vague no gets one question about the reason | [Huang et al. 2017, follow-up questions](https://pubmed.ncbi.nlm.nih.gov/28447835/), [Gong on objections](https://live.gong.io/public/76/Gong-Labs-Live!-eb373697/0adf9825) |
| Never argue; accept the second no | [Motivational interviewing](https://pmc.ncbi.nlm.nih.gov/articles/PMC5958907/). «You are free to decide» itself has a weak effect ([meta-analysis](https://open.lnu.se/index.php/metapsychology/article/download/2640/3402)), so it is not a set phrase. |
| Show the work done: «راجعت N إعلان في مجالك» | [Buell & Norton 2011](https://www.hbs.edu/ris/Publication%20Files/Norton_Michael_The%20labor%20illusion%20How%20operational_f4269b70-3732-4fc4-8113-72d0c47533e0.pdf). The number is always the real count of reviewed vacancies. |
| Say first that whoever sells a job is a fraud | Egyptian warnings: [Banker](https://www.banker.news/159829), [Masrawy](https://www.masrawy.com/news/news_egypt/details/2026/11/26/3084689/) |
| Do not raise a worry they did not raise | [Osman & Speer, Egyptian job seekers](https://docs.iza.org/dp16599.pdf): a text that set out to correct a fear helped some people and put others off. The same study saw applications fall even with a fee of 200 EGP, so the price stays a real obstacle, not a misunderstanding. |
| Tie the answer to the need they stated, answer the objection, then propose one next step; not under every answer | [Field study of an AI sales agent](https://arxiv.org/html/2610.25461): the better agent did these more often and pressed less. Written by the company that sells it; read it as a hint. `invite` in the model answer carries this rule. |
| Never describe the fee as the price of a job | Reported reading of [Labour Law 14/2025](https://alhasswalawfirm.com/law-library/law-14-2025), art. 43. **Not legal advice; the owner should ask a lawyer.** |

## Lines the model may not cross

No promise of a job, interview or salary; no false hurry or scarcity; no success stories or customer counts; no refund, discount or instalment wording; no
claim that is missing from `SALES_FACTS`. A customer who cannot afford it is told what stays free. Convincing somebody with something untrue
costs a complaint and a banned number, and the people here are looking for work.

## How to judge a change

1. Run the real questions of the last days through the prompt and read every answer: facts, tone, wrong refusals.
2. In production compare, per offer shown: wrote again, chose 1 or 2, asked for the payment details, paid. `events` has `pitch_sent`, `ai_answered`, `subscribe_requested`.
3. Change one thing at a time. With tens of offers a day, small differences are noise.
