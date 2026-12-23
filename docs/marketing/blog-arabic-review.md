# Launch blog posts: Arabic review checklist (#126)

> Written before the rename: «واصل» here is the former name. Use «بَيْنُون» (Baynun) in any copy taken from this page.

**Status:** for a native Saudi Arabic speaker to check before the 6 launch posts
leave `status: draft`. This is an agent's first pass, not the native review.

**Files:** `packages/cms/src/collections/blog/content/<slug>/ar.mdx`, each
compared with its `en.mdx`. Line numbers are as of this commit.

## Summary

- The Baynun claims match English in every post. WhatsApp is not launched yet,
  paid plans and prices are not final, and the hosting region is not published.
  Lead saving and handoff are described the same way in both languages. Claims
  are still subject to #121, and the Chatbase post to #124.
- The items below are meaning shifts, word-for-word translations from English,
  mixed Arabic/Latin text that can render badly right to left, and SEO points.
- SEO:
  - Every title is 31–52 characters and every description 95–132, so none is
    too long.
  - The keyword is in the first paragraph of none of the 6 posts.
  - The keyword is not in the title, word for word, in 3 posts.

For each item, tick it once you have fixed it or decided to keep it as is.

## chatbase-vs-baynun

- [ ] `ar.mdx:2` «بديل شات بيس بالعربي: مقارنة بين Chatbase وواصل»: the English title says "choosing an AI agent for Arabic customer service". This title mixes شات بيس with Chatbase, and «بالعربي» is colloquial. Keep it if it is the search term on purpose; otherwise «بديل شات بيس بالعربية: مقارنة بين Chatbase وواصل».
- [ ] `ar.mdx:11` «فما يهمك أبعد من قائمة الميزات»: word for word from English, and the keyword is not in the paragraph. Suggest «فالمهم لك لا يقتصر على قائمة الميزات. وإن كنت تبحث عن بديل شات بيس بالعربي، يقارن هذا المقال…».
- [ ] `ar.mdx:13` «كما اطلعنا عليها في 5 ديسمبر 2026» and «وChatbase»: word for word, and «و» joined to a Latin word can render badly right to left. Suggest «بحسب ما اطلعنا عليه في 5 ديسمبر 2026» and «مقارنة واصل مع Chatbase».
- [ ] `ar.mdx:19` «وهو عربي من الأساس»: reads awkwardly. Suggest «وقد صُمّم للعربية أولًا».
- [ ] `ar.mdx:25` Chatbase plan prices: unclear that "monthly" covers all three plans, US$ not stated, uneven «بـ 40», and «وBasic». Suggest «…خطة Hobby بـ40 دولارًا أمريكيًا شهريًا، وخطة Basic بـ150، وخطة Business بـ500 عند الدفع الشهري، وأقل بنسبة 20% عند الدفع السنوي…».
- [ ] `ar.mdx:27` «فلم تُعتمد بعد»: can read as "not approved" rather than "not final". Suggest «فلم تتحدد نهائيًا بعد».
- [ ] `ar.mdx:33` «فأبقِه على أداتك الحالية في الوقت الحاضر»: unclear pronoun, and it says "now" twice. Suggest «فاستمر في استخدام أداتك الحالية لواتساب حاليًا».
- [ ] `ar.mdx:50` «منتجًا من اليمين إلى اليسار»: word for word. Suggest «منتجًا بواجهة عربية تعمل من اليمين إلى اليسار».
- [ ] `ar.mdx:57` «إلى قائمته المسموحة، ثم ضع وسم السكربت»: word for word, and unclear to store owners. Suggest «أضف نطاق موقعك إلى قائمة النطاقات المسموح بها، ثم ضع كود التضمين مكان أداة Chatbase».
- [ ] `ar.mdx:69` «هل أحتاج إلى نقل بياناتي من Chatbase؟»: the English says "export anything". Suggest «هل أحتاج إلى تصدير أي شيء من Chatbase؟».

## chatbot-lead-capture

- [ ] `ar.mdx:3` «يجمع العملاء المحتملين بذكاء»: «بذكاء» adds a claim the English ("that works") does not make. Suggest «بفعالية».
- [ ] `ar.mdx:11` «فيصبح نموذجًا يحجب الإجابة»: «نموذج» can mean a form or an AI model, and the keyword is not in the paragraph. Suggest «استمارة»; open the paragraph with «شات بوت لجمع العملاء المحتملين…».
- [ ] `ar.mdx:15` «هل تحب أن يتواصل معك فريقنا بعرض سعر؟».: «تحب» is colloquial, and there is a full stop after «؟». Suggest «هل تودّ…؟» and drop the full stop.
- [ ] `ar.mdx:19` «يقلل احتمال إكمال الزائر»: the object is missing. Suggest «يقلل احتمال أن يُكمل الزائر بياناته».
- [ ] `ar.mdx:26` «ويلزم تدخل شخص»: the handoff post uses «موظف». Suggest «ويلزم تدخل أحد الموظفين».
- [ ] `ar.mdx:35` «من تم التواصل معه»: weak «تم» phrasing. Suggest «من تواصلنا معه ومن ينتظر».
- [ ] `ar.mdx:45` «يقل ذلك كثيرًا»: «كثيرًا» overstates the English "less so". Suggest «يقل ذلك حين تجيب أولًا…».

## human-handoff-best-practices

- [ ] `ar.mdx:3` description: short (95 characters) and drops "AI chatbot". Suggest «متى يحوّل الشات بوت المحادثة إلى موظف، وكيف تجعل التحويل سلسًا دون أن يكرر العميل كلامه، وكيف تتعلم من كل محادثة محوّلة.».
- [ ] `ar.mdx:11` «التحويل الجيد يجعل الانتقال يبدو محادثة واحدة لا محادثتين»: word for word, and the keyword is not in the paragraph. Suggest «والتحويل الجيد من الشات بوت إلى موظف يُشعر العميل أنها محادثة واحدة متصلة».
- [ ] `ar.mdx:19` «شكوى، أو استرداد، أو دفع، أو صحة»: bare nouns read oddly. Suggest «الشكاوى، والاسترداد، والمدفوعات، والمسائل الصحية».
- [ ] `ar.mdx:24` «ولا تتركه يحادث الصمت»: word for word ("talking to silence"). Suggest «ولا تتركه ينتظر دون رد».
- [ ] `ar.mdx:26` «فلا يجيب صوتان في وقت واحد»: word for word. Suggest «فلا يرد الوكيل والموظف معًا».
- [ ] `ar.mdx:27` «أغلق الحلقة.»: word for word ("close the loop"). Suggest «أنهِ المحادثة.».
- [ ] `ar.mdx:29` heading «غطِّ أوقات الإغلاق»: does not read naturally. Suggest «خارج أوقات الدوام».
- [ ] `ar.mdx:31` «ليلًا وفي العطل» and «نافذة الـ24 ساعة»: the English says "weekends", and «الـ24» joins Arabic to digits. Suggest «ليلًا وفي عطلة نهاية الأسبوع» and «نافذة الرد (24 ساعة)».
- [ ] `ar.mdx:35` «إلى معرفته»: vague. The dashboard section is «المعرفة». Suggest «إلى قسم المعرفة لدى الوكيل».

## train-ai-agent-on-your-website

- [ ] `ar.mdx:4` keyword «بوت من موقعك»: an unnatural search phrase, not in the title or the first paragraph. Suggest «تدريب شات بوت على موقعك», and use it on lines 2 and 11.
- [ ] `ar.mdx:2` «كيف تبني شات بوت يتعلم من موقعك»: the English is about training on website content. Suggest «كيف تدرّب شات بوت على محتوى موقعك».
- [ ] `ar.mdx:25` «الاسترجاع والاستبدال»: the meaning differs. The English says returns and refunds; «الاستبدال» is an exchange. Suggest «الاسترجاع واسترداد المبلغ».
- [ ] `ar.mdx:17` «تطلب خطوة **المعلومات** عند إنشاء الوكيل عنوان موقعك»: the object is too far from the verb. Suggest «في واصل، تطلب منك خطوة **المعلومات** أثناء إعداد الوكيل عنوانَ موقعك».
- [ ] `ar.mdx:29` «لا تظهر إلا بالسكربتات»: too technical and vague. Suggest «لا يظهر محتواها إلا بعد تحميل سكربتات (JavaScript)».
- [ ] `ar.mdx:35` heading «اختبره كما يسأله العميل»: awkward. Suggest «اختبره كأنك عميل».
- [ ] `ar.mdx:37` «بكلماتهم ولهجتهم»: drops "including Saudi dialect". Suggest «بكلماتهم، بما فيها اللهجة السعودية».
- [ ] `ar.mdx:41` «المصادر التي لم يعد ينبغي أن يستخدمها»: clunky. Suggest «واحذف المصادر القديمة التي لم تعد صالحة».
- [ ] `ar.mdx:51` «وأن يقول ذلك حين لا يجد الإجابة»: unclear «ذلك». Suggest «وأن يوضح أنه لا يعرف حين لا يجد الإجابة».

## whatsapp-24-hour-window

- [ ] `ar.mdx:3` «وكيف تعيد القوالب فتح المحادثة»: can read as templates reopening the window, which contradicts line 38 (only the customer's message reopens it). Suggest «…عبر واتساب API للأعمال… وكيف تستأنف المحادثة بقوالب الرسائل».
- [ ] `ar.mdx:2` / `ar.mdx:4` title «نافذة الـ24 ساعة» vs keyword «نافذة 24 ساعة واتساب»: they do not match, and «الـ24» has the same Arabic-plus-digits problem. Suggest «نافذة 24 ساعة في واتساب: شرح مبسط».
- [ ] `ar.mdx:11`: the keyword is not in the first paragraph. Suggest ending it with «يشرح هذا المقال نافذة 24 ساعة في واتساب وكيف تتعامل معها.».
- [ ] `ar.mdx:26` «وصلنا جواب سؤالك»: colloquial. Suggest «لدينا إجابة عن سؤالك».
- [ ] `ar.mdx:30` heading «أين يأتي دور واصل»: word for word ("where Baynun fits"). Suggest «ما دور واصل؟».

## whatsapp-business-api-saudi-arabia

- [ ] `ar.mdx:17` «باسم منشأتك الرسمي وموقعها»: the English says website; «موقعها» can read as a physical location. Suggest «وموقعها الإلكتروني».
- [ ] `ar.mdx:19` «رقم جوال للـAPI»: the English says "phone number"; «جوال» implies a mobile only. Suggest «رقم هاتف لواجهة API».
- [ ] `ar.mdx:11` «(وتسمي ميتا النسخة المستضافة لديها _Cloud API_)»: the brackets end in Latin text and can be mirrored right to left, and the keyword is missing. Suggest «…تحتاج إلى **واتساب API للأعمال** في السعودية. وتسمّي ميتا النسخة التي تستضيفها _Cloud API_.».
- [ ] `ar.mdx:13` «ما تجهّزه قبل الربط»: reads as a statement, not advice. Suggest «ما ينبغي أن تجهّزه قبل الربط».
- [ ] `ar.mdx:25` «وتراجعه ميتا مقابل نشاطك… ولا كلمة بحث»: word for word. Suggest «وتتحقق ميتا من مطابقته لنشاطك… لا شعارًا دعائيًا ولا كلمات مفتاحية».
- [ ] `ar.mdx:37` and `ar.mdx:55` «لأي برنامج يعمل فوق الـAPI»: word for word ("on top of"). Suggest «لأي منصة مبنية على واجهة API».
- [ ] `ar.mdx:39` heading «أين يأتي دور واصل»: same as the 24-hour post. Suggest «ما دور واصل؟».
- [ ] `ar.mdx:2`: the title does not contain the keyword «واتساب API السعودية». Suggest «واتساب API للأعمال في السعودية: ما تحتاجه قبل أن تبدأ».

## Terms to settle once, across all posts

| Term                | Options                                          | Suggested                                                                 |
| ------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| Chatbot             | شات بوت / روبوت محادثة / الوكيل الذكي            | «شات بوت» in titles and keywords; «الوكيل الذكي» in body (matches the UI) |
| Lead                | عميل محتمل / ليد                                 | «عميل محتمل» (matches the UI)                                             |
| Form                | نموذج / استمارة                                  | «استمارة», so «نموذج» means only an AI model                              |
| Template            | قالب / نموذج رسالة                               | «قالب رسالة» (matches the UI)                                             |
| 24-hour window      | نافذة الـ24 ساعة / نافذة الرد (24 ساعة)          | «نافذة الرد (24 ساعة)» in body, «نافذة 24 ساعة» in titles; never «الـ24»  |
| WhatsApp API        | واتساب API للأعمال / الـAPI                      | «واتساب API للأعمال» first, then «واجهة API»; never «الـAPI»              |
| Meta                | ميتا / Meta                                      | «ميتا» in text; product names stay in Latin                               |
| Handoff staff       | شخص / موظف / أحد أعضاء الفريق                    | «موظف»                                                                    |
| Widget / embed      | أداة المحادثة / ويدجت; وسم السكربت / كود التضمين | «أداة المحادثة» and «كود التضمين»; avoid «نافذة» for the widget           |
| Knowledge           | المعرفة / المعلومات                              | «المعلومات» only for the setup step; «المعرفة» otherwise                  |
| "Where Baynun fits" | أين يأتي دور واصل / ما دور واصل؟                 | «ما دور واصل؟»                                                            |

## Sign-off

- [ ] Native Saudi Arabic speaker reviewed all 6 posts (name, date):
- [ ] Claims approved under #121
- [ ] `chatbase-vs-baynun` cleared under #124
